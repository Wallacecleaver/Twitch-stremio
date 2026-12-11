'use strict';
// Cœur de l'addon : données (cache), manifeste, catalogues, fiches et sources.
const val = require('./valorant');
const tw = require('./twitch');
const disc = require('./discover');
const fn = require('./fortnite');
const rl = require('./rocketleague');
const M = require('./model');
const siteLib = require('./site');
const CHANNELS = require('./channels');
const { RL_COMPS } = require('./prefs');

// Une lecture partagée par jeu. Un échec conserve la dernière réponse de ce jeu.
let schedules = new WeakMap();
const DAY = 24 * 3600e3;
function reset() { schedules = new WeakMap(); repCache.clear(); }
function cachedSchedule(S, game, read, force) {
  const entries = schedules.get(S) || new Map();
  schedules.set(S, entries);
  const entry = entries.get(game) || {};
  entries.set(game, entry);
  if (entry.pending) return entry.pending;
  if (!force && entry.expires > Date.now()) return entry.result;
  const last = entry.last && entry.last.checkedAt > Date.now() - DAY ? entry.last : null;
  entry.pending = read().then(data => {
    const checkedAt = Date.now();
    if (!data.errors.length) entry.last = { matches: data.matches, checkedAt };
    const received = new Set(data.matches.map(m => m.raw));
    const missing = data.incomplete?.length ? (last?.matches || []).filter(m => data.incomplete.includes(m.league.slug) && !received.has(m.raw)) : [];
    return { ...data, game, matches: data.matches.concat(missing), stale: data.stale || missing.length > 0, checkedAt, lastSuccessAt: entry.last?.checkedAt };
  }, () => ({
    game, matches: last?.matches || [], stale: !!last, checkedAt: Date.now(), lastSuccessAt: last?.checkedAt,
    errors: ['Calendrier ' + GAMES[game].name + ' indisponible.'],
  })).then(data => {
    entry.expires = Date.now() + (data.errors.length ? 60e3 : 2 * 60e3);
    entry.result = data;
    return data;
  }).finally(() => { delete entry.pending; });
  return entry.pending;
}

async function load(S, { force = false, comps = S.comps } = {}) {
  const results = (await Promise.all(Object.keys(GAMES).map(game => {
    const ids = S.comps.filter(id => (COMPS[id].game || 'val') === game);
    if (!ids.some(id => comps.includes(id))) return null;
    const args = { comps: ids, startYear: S.startYear, force };
    const read = () => {
      if (game === 'rl') return rl.matches(args);
      if (game !== 'fn') return val.matches({ ...args, extra: S.extraKeywords });
      const logos = { ...S.fortnite.logos, ...Object.fromEntries(ids.filter(id => S.compMeta[id]?.logo).map(id => [id, S.compMeta[id].logo])) };
      return fn.matches({ ...args, F: { ...S.fortnite, logos } });
    };
    return cachedSchedule(S, game, read, force);
  }))).filter(Boolean);
  const now = Date.now();
  const current = m => {
    if (m.game === 'fn') return { ...m, state: fn.stateOf(m.startTime, m.endTime, now) };
    if (m.state === 'live' && m.startTime < now - 6 * 3600e3) return { ...m, state: 'unknown' };
    return m;
  };
  const matches = results.flatMap(r => r.matches).filter(m => comps.includes(m.comp)).map(current).sort((a, b) => a.startTime - b.startTime);
  return {
    matches,
    errors: results.flatMap(data => data.errors || []),
    stale: results.some(data => data.stale),
    sources: results.map(({ game, errors, stale, checkedAt, lastSuccessAt }) => {
      const mine = matches.filter(m => (m.game || 'val') === game);
      return {
        game: GAMES[game].name, total: mine.length, live: mine.filter(m => m.state === 'live').length,
        upcoming: mine.filter(m => m.state === 'upcoming' && m.startTime >= now).length,
        errors, stale: !!stale, checkedAt, lastSuccessAt,
      };
    }),
  };
}
const byRaw = (data, raw) => data.matches.find(m => m.raw === String(raw));

// ---------- affichage ----------
const FLAG = { FR: '🇫🇷', EN: '🇬🇧', ES: '🇪🇸', PT: '🇧🇷', SV: '🇸🇪', DE: '🇩🇪' };
const star = (m, cfg) => (M.hasTeam(m, cfg.teams) ? '⭐ ' : '');
const stateLabel = m => (m.state === 'live' ? '🔴 En direct' : m.state === 'done' ? '📼 Rediffusion' : m.state === 'unknown' ? 'Statut non confirmé' : '⏳ ' + M.fmtDate(m.startTime));
function scoreLine(m) {
  const [a, b] = M.teamsOf(m);
  if (a.score == null || b.score == null) return '';
  return (a.win ? '✅ ' : '') + M.shortOf(a) + ' ' + a.score + ' - ' + b.score + ' ' + M.shortOf(b);
}
function describe(m, cfg) {
  if (m.state === 'unknown') return [M.matchTitle(m), [m.event.name, m.stage].filter(Boolean).join(' · '), M.fmtDate(m.startTime), 'Le statut de cette rencontre reste à confirmer.'].join('\n');
  if (m.solo) return [m.event.name, [m.teams[0].name, m.stage].filter(Boolean).join(' · '), M.fmtDate(m.startTime), '', m.state === 'done' ? 'Rediffusion de la session (sans spoiler).' : m.state === 'live' ? '🔴 Session en cours : lives Twitch disponibles.' : 'Les lives Twitch apparaissent ici au début de la session.'].join('\n');
  const [a, b] = M.teamsOf(m);
  return [a.name + ' contre ' + b.name, [m.event.name, m.stage, m.bestOf ? 'BO' + m.bestOf : ''].filter(Boolean).join(' · '), M.fmtDate(m.startTime), '',
    m.state === 'done' ? (cfg.score && scoreLine(m) ? scoreLine(m) : 'Rediffusion du match complet (sans spoiler).') : m.state === 'live' ? '🔴 Match en cours : lives Twitch disponibles.' : 'Les lives Twitch apparaissent ici au début du match.'].join('\n');
}

// ---------- adresses des images (générées à la demande) ----------
const posterOn = S => S.feat.posters && require('./poster').available();
const DESIGN = 10; // à augmenter quand le design des affiches change (force Stremio à recharger les images)
const ver = (m, cfg) => ['d' + DESIGN, m.state, m.startTime % 100000, cfg.score ? 1 : 0].join('-');
const img = (base, kind, m, cfg) => base + '/' + kind + '/' + m.raw + '.png?v=' + ver(m, cfg);

function matchMeta(m, cfg, S, origin) {
  const [a, b] = M.teamsOf(m), P = posterOn(S);
  return {
    id: M.key(m), type: 'movie', name: m.solo ? m.event.name + ' · ' + m.teams[0].name : star(m, cfg) + M.shortOf(a) + ' vs ' + M.shortOf(b), posterShape: P ? 'poster' : 'square',
    poster: P ? img(origin, 'poster', m, cfg) : a.logo || b.logo || undefined, background: P ? img(origin, 'bg', m, cfg) : undefined,
    description: describe(m, cfg), releaseInfo: m.state === 'live' ? '🔴 En direct' : m.state === 'unknown' ? 'Statut non confirmé' : M.fmtDate(m.startTime), genres: [m.event.name, m.stage, gameOf(m).name].filter(Boolean), released: new Date(m.startTime).toISOString(),
    ...(m.sourceUrl && { links: [{ name: 'Voir le tournoi sur BLAST', category: 'Rocket League', url: m.sourceUrl }] }),
  };
}

// ---------- manifeste ----------
const COMPS = { intl: { name: '🌍 Masters & Champions', label: 'Masters & Champions' }, emea: { name: '🇪🇺 VCT EMEA', label: 'VCT EMEA' }, ewc: { name: '🏆 Esports World Cup', label: 'Esports World Cup' }, gc: { name: '💜 Game Changers', label: 'Game Changers' }, lolw: { name: '🌍 Worlds & MSI (LoL)', label: 'Worlds & MSI', game: 'lol' }, lec: { name: '🇪🇺 LEC (LoL)', label: 'LEC', game: 'lol' }, lfl: { name: '🇫🇷 LFL (LoL)', label: 'LFL', game: 'lol' }, lolewc: { name: '🏆 Esports World Cup (LoL)', label: 'EWC (LoL)', game: 'lol' }, fnmajor: { name: '🎯 FNCS Majors et Solo (Fortnite)', label: 'FNCS Majors et Solo', game: 'fn' }, fnworld: { name: '🌍 Championnat du monde (Fortnite)', label: 'Global Championship', game: 'fn' }, fnewc: { name: '🏆 Esports World Cup (Fortnite)', label: 'EWC (Fortnite)', game: 'fn' } };
for (const comp of RL_COMPS) COMPS[comp.id] = comp;
const GAMES = {
  rl: { name: 'Rocket League', host: 'https://blast.tv/rl/tournaments', re: /^rocket league$/i },
  val: { name: 'Valorant', host: 'https://valorantesports.com/fr-FR/', re: /valorant/i },
  lol: { name: 'League of Legends', host: 'https://lolesports.com/fr-FR', re: /league of legends/i },
  fn: { name: 'Fortnite', host: 'https://www.fortnite.com/competitive', re: /fortnite/i },
};
const gameOf = m => GAMES[m.game] || GAMES.val;
const COMP_ORDER = Object.keys(COMPS);
const PAGE_SIZE = 30;
function catalogs(S, cfg) {
  const CN = S.catNames || {}, CM = S.compMeta || {};
  const games = [...new Set(cfg.comps.map(id => GAMES[COMPS[id].game || 'val'].name))];
  const genre = games.length > 1 ? [{ name: 'genre', isRequired: false, options: games }] : [];
  const skip = { name: 'skip', isRequired: false };
  const cats = [{ type: 'movie', id: 'val-live', name: CN.live || '🔴 En direct & à venir', extra: genre }];
  if (cfg.teams.length) cats.push({ type: 'movie', id: 'val-team', name: CN.team || '⭐ Mon équipe', extra: genre });
  for (const c of COMP_ORDER) if (cfg.comps.includes(c)) cats.push({ type: 'series', id: 'val-c-' + c, name: (CM[c] && CM[c].name) || COMPS[c].name });
  if (S.feat.replays) cats.push({ type: 'movie', id: 'val-replays', name: CN.replays || '📼 Rediffusions', extra: [...genre, skip] });
  cats.push({ type: 'movie', id: 'val-find', name: 'Recherche de matchs', extra: [{ name: 'search', isRequired: true }, ...genre, skip] });
  return cats.map(cat => ({ ...cat, name: 'Esport · ' + cat.name }));
}

// ---------- catalogues ----------
async function catalog(type, id, S, cfg, origin, extra = new URLSearchParams()) {
  const c = /^val-c-(\w+)$/.exec(id);
  const genre = extra.get('genre'), skipValue = extra.get('skip') || '';
  const offset = /^\d{1,5}$/.test(skipValue) ? Number(skipValue) : 0;
  const query = M.slug((extra.get('search') || '').slice(0, 100)).split('-').filter(w => w && !['vs', 'contre'].includes(w));
  if (id === 'val-find' && !query.length) return [];
  const comps = c ? [c[1]] : cfg.comps.filter(id => !genre || GAMES[COMPS[id].game || 'val'].name === genre);
  const { matches: mine } = await load(S, { comps });
  if (type === 'movie' && id === 'val-live') return M.upcomingList(mine, { upcoming: S.feat.upcoming }).map(m => matchMeta(m, cfg, S, origin));
  if (type === 'movie' && id === 'val-team') {
    const t = mine.filter(m => M.hasTeam(m, cfg.teams)), live = M.upcomingList(t, { upcoming: 40 }), done = M.doneList(t, S.feat.doneMax);
    return [...live, ...done].map(m => matchMeta(m, cfg, S, origin));
  }
  if (type === 'movie' && id === 'val-replays') return S.feat.replays ? M.doneList(mine, S.feat.doneMax).slice(offset, offset + PAGE_SIZE).map(m => matchMeta(m, cfg, S, origin)) : [];
  if (type === 'movie' && id === 'val-find') {
    const found = mine.filter(m => {
      const tokens = M.slug([m.event.name, m.stage, m.year, gameOf(m).name, COMPS[m.comp].label, S.compMeta[m.comp]?.name, ...m.teams.flatMap(t => [t.name, t.code])].join(' ')).split('-');
      return query.every(word => tokens.some(token => word.length < 3 ? token === word : token.startsWith(word)));
    });
    const ordered = [...M.upcomingList(found, { upcoming: found.length }), ...M.doneList(found, found.length)];
    return ordered.slice(offset, offset + PAGE_SIZE).map(m => matchMeta(m, cfg, S, origin));
  }
  if (type === 'series' && c && COMPS[c[1]]) return M.eventsOf(mine, c[1]).map(e => eventMeta(e, cfg, S, origin, false));
  return [];
}
const dateRange = e => { const f = t => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: M.TZ }), a = e.matches[0].startTime, b = e.matches[e.matches.length - 1].startTime; return f(a) === f(b) ? f(a) : f(a) + ' → ' + f(b); };
// Un événement = une série. Saison = phase (Semaine 1, Play-offs, Finale…), épisode = match.
function eventMeta(e, cfg, S, origin, withVideos) {
  const P = posterOn(S), n = e.matches.length, done = e.matches.filter(x => x.state === 'done').length, up = e.matches.filter(x => x.state === 'upcoming').length, lv = e.matches.filter(x => x.state === 'live').length;
  const pv = '?v=d' + DESIGN + '-' + n + '-' + lv, url = P ? origin + '/poster/event/' + e.key + '.png' + pv : undefined;
  const mine = e.matches.filter(x => M.hasTeam(x, cfg.teams)).length, CMe = (S.compMeta || {})[e.comp] || {};
  const meta = {
    id: 'val:e:' + e.key, type: 'series', name: e.event.name, posterShape: 'poster', poster: url || e.event.logo || undefined, background: url, logo: ((S.compMeta || {})[e.comp] || {}).logo || e.event.logo || undefined,
    description: [(CMe.name || (COMPS[e.comp] || {}).label) + ' · ' + dateRange(e), ...(e.event.info ? ['📍 ' + e.event.info] : []), ...(CMe.desc ? [CMe.desc] : []), n + ' matchs · ' + (lv ? '🔴 ' + lv + ' en direct · ' : '') + done + ' terminés · ' + up + ' à venir' + (mine ? ' · ⭐ ' + mine + ' pour ton équipe' : ''), '',
      ...e.stages.map(s => '• ' + s.name + ' (' + s.matches.length + ')'), '', 'Saison = phase de la compétition · épisode = un match.'].join('\n'),
    releaseInfo: String(e.year), genres: [CMe.name || (COMPS[e.comp] || {}).label || 'Valorant', (GAMES[(COMPS[e.comp] || {}).game] || GAMES.val).name],
  };
  if (!withVideos) return meta;
  meta.videos = e.stages.flatMap(s => s.matches.map((x, i) => ({
    id: M.key(x), title: star(x, cfg) + M.matchTitle(x) + (s.name !== 'Matchs' ? ' · ' + s.name : ''), season: s.n, episode: i + 1, released: new Date(x.startTime).toISOString(),
    thumbnail: P ? img(origin, 'thumb', x, cfg) : (M.teamsOf(x)[0].logo || undefined), overview: [stateLabel(x), cfg.score && x.state === 'done' ? scoreLine(x) : ''].filter(Boolean).join(' · '),
  })));
  return meta;
}

// ---------- fiches ----------
async function meta(type, id, S, cfg, origin) {
  const data = await load(S, { comps: cfg.comps }), mine = data.matches;
  const em = /^val:e:([\w-]+)$/.exec(id);
  if (em) { const e = M.eventsOf(mine).find(x => x.key === em[1]); return e ? eventMeta(e, cfg, S, origin, true) : null; }
  const raw = M.parseKey(id), m = raw && byRaw(data, raw);
  if (!m) return null;
  const mm = matchMeta(m, cfg, S, origin);
  if (cfg.score && m.solo && m.state === 'done' && m.lb && S.fortnite.stats) {
    const top = await fn.topPlayers(m.lb).catch(() => null);
    if (top && top.length) mm.description += '\n\n🏅 Classement : ' + top.map(p => p.rank + '. ' + p.name + ' (' + p.score + ' pts)').join(', ') + '.';
  }
  return mm;
}
// événement par identifiant (pour l'affiche de la série)
async function eventByKey(S, cfg, key) { const data = await load(S, { comps: cfg.comps }); return M.eventsOf(data.matches).find(x => x.key === key) || null; }

// ---------- sources ----------
const up = s => String(s || '').toUpperCase();
const TOPICS = {
  rlopen: /\b(rlcs|regional open|lcq)\b/, rlmajor: /\b(?:rlcs|rocket league)\b.*\bmajor\b|\bmajor\b.*\b(?:rlcs|rocket league)\b/,
  rlworld: /\b(worlds|world championship|championnat du monde)\b/, rlclub: /\b(club championship|club kick off|kick off|club league|club finale|rlcs club)\b/,
  rlewc: /\b(ewc|esports world cup)\b/,
  intl: /\b(masters|valorant champions|vct champions)\b/, emea: /\bvct emea\b/, gc: /\b(game changers|vct gc)\b/,
  ewc: /\b(ewc|esports world cup)\b/, lolw: /\b(worlds|msi|first stand|championnat du monde)\b/,
  lec: /\blec\b/, lfl: /\b(lfl|ligue francaise)\b/, lolewc: /\b(ewc|esports world cup)\b/,
  fnmajor: /\b(fncs|fortnite champion series)\b/, fnworld: /\b(global championship|fncs worlds)\b/,
  fnewc: /\b(ewc|esports world cup)\b/,
};

function matchingTitles(match, onlyMatch) {
  const teams = M.teamsOf(match).filter(t => t.code && t.code !== 'TBD');
  const normalized = value => M.slug(value).replace(/-/g, ' ');
  const event = normalized(match.event.name).replace(/\b20\d\d\b/g, '').replace(/\s+/g, ' ').trim();
  const major = /\bmajor (\d{1,2})\b/.exec(event)?.[1];
  const teamHits = title => teams.filter(t => [t.code, t.name, ...(t.aliases || [])].some(value => {
    const word = normalized(value);
    return word.length >= 2 && (' ' + title + ' ').includes(' ' + word + ' ');
  })).length;
  const topic = TOPICS[match.comp];
  return (value, { official = false, eventChannel = false } = {}) => {
    if (eventChannel) return true;
    const title = normalized(value);
    if (match.solo) {
      if (event.length > 4 && title.includes(event)) return true;
      if (match.comp === 'fnmajor' && /\b(cash cup|global championship|fncs worlds|ewc)\b/.test(title)) return false;
      const titleMajor = /\bmajor (\d{1,2})\b/.exec(title)?.[1];
      if (major && titleMajor && major !== titleMajor) return false;
      return onlyMatch && topic.test(title);
    }
    const hits = teamHits(title);
    if (hits >= 2) return true;
    // Un live annoncé sans adversaires reste utilisable quand la chaîne officielle couvre la seule rencontre en cours.
    if (official && onlyMatch && topic.test(title)) return true;
    return onlyMatch && hits === 1 && topic.test(title) && /\b(co stream|costream|cast|watch party|vs|contre)\b/.test(title);
  };
}

// chaînes surveillées + co-streamers des équipes qui jouent ce match
function channelsFor(m, S, cfg) {
  const game = m.game || 'val';
  const configured = siteLib.channelsAll(S).filter(c => (c.game || 'val') === game);
  const blocked = new Set(configured.filter(c => c.off).map(c => c.login));
  const by = new Map(configured.filter(c => !c.off).map(c => [c.login, { ...c }]));
  for (const t of M.teamsOf(m)) {
    // Équipe suivie sur la page /Esport : les casteurs cochés (ou ceux d'office) sont retenus même si leur titre ne cite pas le match.
    const followed = cfg?.follow?.[m.comp]?.find(f => M.hasTeam({ teams: [t] }, [f.name, f.code]));
    const picked = followed && cfg.casters?.[followed.key];
    for (const c of picked || siteLib.teamCasters(S, game, t.code)) {
      const cur = by.get(c.login) || { login: c.login, label: c.label, lang: c.lang, role: 'Co-stream' };
      // Diffusion officielle dans la langue de l'équipe : elle reste « Officiel ».
      if (game === 'rl' && Object.hasOwn(CHANNELS.LANG_CASTS, c.login)) Object.assign(cur, { role: 'Officiel', lang: CHANNELS.LANG_CASTS[c.login].lang, home: true });
      else cur.team = up(t.code);
      cur.label = c.label || cur.label; cur.chosen = cur.chosen || !!followed; by.set(c.login, cur);
    }
  }
  for (const login of m.channels || []) {
    const channel = by.get(login) || { login, label: login, lang: 'EN', role: 'Co-stream', game: 'fn' };
    by.set(login, { ...channel, eventChannel: true });
  }
  if (m.game === 'fn') { // Fortnite : co-streamers habituels (dashboard) et joueurs choisis par le spectateur
    for (const c of (S.fortnite || {}).suggest || []) { const cur = by.get(c.login) || { login: c.login, label: c.label, lang: c.lang, role: 'Co-stream', game: 'fn' }; cur.trusted = true; by.set(c.login, cur); }
    const mine = (cfg?.teams || []).map(M.norm);
    for (const x of S.fortnite.structures) if (mine.includes(M.norm(x.name))) for (const c of x.channels || []) { const cur = by.get(c.login) || { login: c.login, label: c.label, lang: c.lang, role: 'Co-stream', game: 'fn' }; cur.player = true; cur.struct = x.name; by.set(c.login, cur); }
  }
  return [...by.values()].filter(c => !blocked.has(c.login));
}
// Rocket League joue deux matchs en parallèle et ses titres de live citent rarement les équipes.
function rlCovers(m, c, title) {
  const now = Date.now();
  const started = m.state === 'live' || (m.state === 'upcoming' && m.startTime <= now + 5 * 60e3 && m.startTime >= now - 2 * 3600e3);
  if (m.game !== 'rl' || !started) return false;
  // Un casteur d'une des deux équipes, en live sur le jeu pendant le match, le commente.
  if (c.team) return true;
  if (c.role !== 'Officiel' || /\b(?:vs|versus)\b/i.test(title || '')) return false;
  const event = /rlcs|kick-?off|major|world|championship|ewc|open/i.test(title || '');
  // La diffusion dans la langue d'une des équipes est proposée quelle que soit la chaîne du match.
  if (c.home) return event;
  // BLAST indique la chaîne du match : seule la chaîne française suit en plus le flux principal.
  if (m.channels?.length) return c.login === 'rocketbaguette' && m.channels.includes('rocketleague');
  // Chaîne non précisée : on propose les flux officiels, le spectateur choisit principal ou secondaire.
  return event;
}
const dur = parts => { let t = 0; for (const p of parts) { if (p.e == null) return 0; t += p.e - p.s; } return t; };
const fmtDur = s => { const h = Math.floor(s / 3600), mn = Math.round((s % 3600) / 60); return h ? h + ' h ' + String(mn).padStart(2, '0') : mn + ' min'; };
async function liveSources(m, cfg, S, playbackUrl, onlyMatch) {
  const chans = channelsFor(m, S, cfg), favs = cfg.teams.map(M.norm);
  const lang = cfg.lang === 'all' ? 'FR' : cfg.lang;
  const teams = M.teamsOf(m).filter(t => t.code && t.code !== 'TBD');
  const favoriteCodes = new Set(teams.filter(t => [t.name, t.code, ...(t.aliases || [])].some(name => favs.includes(M.norm(name)))).map(t => up(t.code)));
  const G = gameOf(m), about = matchingTitles(m, onlyMatch);
  const known = chans.map(c => c.login);
  const disabled = siteLib.channelsAll(S).filter(c => c.game === (m.game || 'val') && c.off).map(c => c.login);
  const [st, found] = await Promise.all([
    tw.liveStatus(known, AbortSignal.timeout(4500)).catch(() => ({})),
    S.feat.discover ? disc.discover(m, about, known.concat(disabled)).catch(() => []) : [],
  ]);
  const live = chans.filter(c => st[c.login]?.live && G.re.test(st[c.login].game || '')
    && (about(st[c.login].title, { official: c.role === 'Officiel', eventChannel: c.eventChannel || c.chosen }) || rlCovers(m, c, st[c.login].title)))
    .map(c => ({ ...c, ...st[c.login], label: c.label, lang: c.lang, role: c.role, team: c.team, trusted: c.trusted, player: c.player, chosen: c.chosen, fav: !!c.player || !!c.chosen || favoriteCodes.has(c.team) }))
    .concat(found.map(f => ({ login: f.login, label: f.name, lang: String(f.lang || '').split(/[-_]/)[0], role: 'Trouvé', found: f.found, viewers: f.viewers, game: f.game, title: f.title, team: '', fav: false })));
  const score = c => (c.fav ? 0 : 4) + (c.lang === lang ? 0 : 2) + (c.team ? 0 : 1);
  const list = live.filter(c => cfg.lang === 'all' || c.lang === cfg.lang || c.role === 'Officiel' || c.team || c.found || c.trusted || c.player || c.chosen).sort((a, b) => score(a) - score(b) || (a.role === 'Officiel' ? 0 : 1) - (b.role === 'Officiel' ? 0 : 1) || b.viewers - a.viewers);
  return list.filter(c => tw.LOGIN_RE.test(c.login)).map(c => ({
    name: '🔴 LIVE\n' + c.label,
    title: [(FLAG[c.lang] || c.lang || '🌐') + ' ' + (c.team ? 'Co-stream ' + c.team : c.found ? 'Co-stream ' + (c.found === 'liquipedia' ? '📚 Liquipedia' : '🔎 titre') : c.role), '👁 ' + M.fmtN(c.viewers) + (c.game ? ' · 🎮 ' + c.game.slice(0, 14) : ''), c.fav ? (c.player ? '⭐ ' + (c.struct || 'Ta structure') : '⭐ Ton équipe') : ''].filter(Boolean).join('\n'),
    url: playbackUrl(c.login),
  }));
}

const repCache = new Map();
const RL_MAIN = ['rocketleague', 'rlesports'];
async function rlReplays(m, S, cfg) {
  // Seulement les chaînes officielles, les casteurs des deux équipes et ceux choisis par le spectateur.
  let chans = channelsFor(m, S, cfg).filter(c => c.role === 'Officiel' || c.team || c.chosen);
  const aired = (m.channels || []).filter(login => RL_MAIN.includes(login));
  if (aired.length) chans = chans.filter(c => !RL_MAIN.includes(c.login) || aired.includes(c.login));
  const key = m.raw + ':' + chans.map(c => c.login).sort().join(',');
  const cached = repCache.get(key);
  if (cached && cached.exp > Date.now()) return cached.v;
  const official = rl.replays(m);
  const seen = new Set(official.flatMap(r => r.parts.map(p => p.v)));
  const from = m.startTime - 5 * 60e3, to = m.startTime + Math.max(m.duration || 0, (m.bestOf || 5) * 9 * 60) * 1000 + 20 * 60e3;
  const teams = M.teamsOf(m).map(t => [t.name, t.code, ...(t.aliases || [])].map(M.norm).filter(x => x.length > 2));
  const about = title => /rlcs|rocket ?league|kick-?off|\bmajor\b|\bworlds?\b|\bewc\b/i.test(title)
    || teams.every(names => names.some(name => M.norm(title).includes(name)));
  const res = await Promise.allSettled(chans.map(async ch => ({ ch, parts: tw.partsForWindow((await tw.archives(ch.login)).filter(a => about(a.title)), from, to) })));
  const out = [...official];
  for (const r of res) {
    if (r.status !== 'fulfilled' || !r.value.parts.length || r.value.parts.some(p => seen.has(p.v))) continue;
    const { ch, parts } = r.value;
    out.push({ lang: ch.lang, label: ch.label, parts, yt: [], src: 'archive', team: ch.team, native: !!(ch.team || ch.home || ch.chosen) });
  }
  repCache.set(key, { v: out, exp: Date.now() + (out.length ? 30 * 60e3 : 3 * 60e3) });
  if (repCache.size > 300) repCache.delete(repCache.keys().next().value);
  return out;
}

// Rediffusions : vidéos officielles de chaque manche (API valorantesports.com), sinon archives des chaînes qui ont diffusé le match.
async function replaysOf(m, S, cfg) {
  if (m.game === 'rl') return rlReplays(m, S, cfg);
  const c = repCache.get(m.raw);
  if (c && c.exp > Date.now()) return c.v;
  let out = [];
  if (!m.solo) try { out = (await val.replays(m.raw, m.game || 'val')).map(r => ({ lang: r.lang, label: r.lang === 'FR' ? 'Français' : r.lang === 'EN' ? 'Anglais' : r.lang, parts: r.parts, yt: r.yt || [], src: 'officiel' })); } catch { out = []; }
  if (!out.length) { // repli : archives des chaînes configurées (et co-streamers des équipes) autour de l'heure du match
    const from = m.startTime - 10 * 60e3, to = m.solo ? (m.endTime || m.startTime + 3 * 3600e3) + 30 * 60e3 : m.startTime + (m.bestOf || 3) * 55 * 60e3 + 20 * 60e3;
    const res = await Promise.allSettled(channelsFor(m, S, null).map(async ch => ({ ch, parts: tw.partsForWindow(await tw.archives(ch.login), from, to) })));
    for (const r of res) if (r.status === 'fulfilled' && r.value.parts.length) out.push({ lang: r.value.ch.lang, label: r.value.ch.label, parts: r.value.parts, yt: [], src: 'archive', team: r.value.ch.team });
  }
  repCache.set(m.raw, { v: out, exp: Date.now() + (out.length ? 30 * 60e3 : 3 * 60e3) });
  if (repCache.size > 300) repCache.delete(repCache.keys().next().value);
  return out;
}
const mapsLabel = (games, total) => !games || !games.length || (total === 1 && games.length > 1) ? '🎞 Match complet' : games.length === 1 ? '🗺 Map ' + games[0] : '🗺 Maps ' + games[0] + ' à ' + games[games.length - 1];
function replaySources(cfg, reps, replayUrl) {
  const lang = cfg.lang === 'all' ? 'FR' : cfg.lang;
  // FR et EN uniquement (les autres langues seulement s'il n'y a rien d'autre)
  let list = reps.filter(r => !r.lang || r.lang === 'FR' || r.lang === 'EN' || r.native); if (!list.length) list = reps;
  list = list.filter(r => cfg.lang === 'all' || r.lang === cfg.lang || r.src === 'officiel' || r.native || !list.some(x => x.lang === cfg.lang)).sort((a, b) => (a.lang === lang ? 0 : 1) - (b.lang === lang ? 0 : 1) || (a.src === 'officiel' ? 0 : 1) - (b.src === 'officiel' ? 0 : 1));
  const out = [];
  for (const r of list) {
    const flag = FLAG[r.lang] || '🌐';
    if (r.parts.length) { const d = dur(r.parts); out.push({ name: '📼 REPLAY\n' + (r.lang || 'Twitch'), title: [flag + ' ' + r.label, (r.offsetOnly ? 'À partir du match' : '🎞 Match complet') + (d ? ' · ' + fmtDur(d) : ''), r.src === 'officiel' ? '✅ Source officielle' : '📺 Archive' + (r.team ? ' · ' + r.team : '')].join('\n'), url: replayUrl(r.parts) }); }
    (r.yt || []).forEach(y => out.push({ name: '▶️ YOUTUBE' + (r.lang ? '\n' + r.lang : ''), title: [flag + ' ' + r.label, mapsLabel(y.games, r.yt.length), '✅ Source officielle'].join('\n'), ytId: y.id }));
    if (r.externalUrl) out.push({ name: '▶️ YOUTUBE', title: r.label, externalUrl: r.externalUrl });
  }
  return out.slice(0, 8);
}

async function streams(id, S, cfg, { playbackUrl, replayUrl }) {
  const data = await load(S, { comps: cfg.comps }), raw = M.parseKey(id), m = raw && byRaw(data, raw);
  if (!m) return [];
  const out = [];
  const now = Date.now();
  const near = match => match.state === 'live' || (match.state === 'upcoming' && match.startTime <= now + 30 * 60e3 && match.startTime >= now - 2 * 3600e3);
  if (S.feat.live && near(m)) {
    const onlyMatch = !data.matches.some(other => other.raw !== m.raw && other.comp === m.comp
      && (other.state === 'live' || (m.state !== 'live' && near(other))));
    out.push(...await liveSources(m, cfg, S, playbackUrl, onlyMatch));
    if (m.state === 'live' && m.feed?.youtube) out.push({ name: '▶️ YOUTUBE', title: 'Direct du match', ytId: m.feed.youtube });
  }
  if (S.feat.replays && m.state === 'done') out.push(...replaySources(cfg, await replaysOf(m, S, cfg), replayUrl));
  if (!out.length) {
    if (m.state === 'done') out.push({ name: '📼 BIENTÔT\nRediffusion', title: ['Pas encore publiée.', 'Elle apparaît ici dès que', 'la vidéo est en ligne.'].join('\n'), externalUrl: m.sourceUrl || gameOf(m).host });
    else if (m.state === 'live' || m.state === 'unknown' || m.startTime < now) {
      out.push({ name: 'Direct indisponible', title: 'Aucun direct confirmé pour ce match. Consulte le calendrier officiel.', externalUrl: m.sourceUrl || gameOf(m).host });
    } else {
      const plan = channelsFor(m, S).filter(c => c.team).map(c => c.label);
      out.push({ name: '⏳ À VENIR\n' + M.fmtHour(m.startTime), title: ['Début ' + M.fmtDate(m.startTime), 'Les lives Twitch arrivent', 'ici au début du match.', plan.length ? '📡 Co-stream : ' + plan.slice(0, 3).join(', ') : ''].filter(Boolean).join('\n'), externalUrl: m.sourceUrl || gameOf(m).host });
    }
  }
  return out;
}

module.exports = { reset, load, byRaw, catalogs, catalog, meta, matchMeta, streams, posterOn, eventByKey, COMPS, GAMES, _test: { rlCovers, channelsFor, replaysOf, replaySources } };
