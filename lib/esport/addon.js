'use strict';
// Cœur de l'addon : données (cache), manifeste, catalogues, fiches et sources.
const val = require('./valorant');
const tw = require('./twitch');
const disc = require('./discover');
const fn = require('./fortnite');
const M = require('./model');
const siteLib = require('./site');

// Une lecture partagée par jeu. Un échec conserve la dernière réponse de ce jeu.
let schedules = new WeakMap();
function reset() { schedules = new WeakMap(); repCache.clear(); }
function cachedSchedule(S, game, read, force) {
  const entries = schedules.get(S) || new Map();
  schedules.set(S, entries);
  const entry = entries.get(game) || {};
  entries.set(game, entry);
  if (entry.pending) return entry.pending;
  if (!force && entry.expires > Date.now()) return entry.result;
  entry.pending = read().then(data => {
    entry.last = data;
    return data;
  }, () => ({
    matches: entry.last?.matches || [],
    errors: ['Calendrier ' + GAMES[game].name + ' indisponible.'],
    stale: !!entry.last,
  })).then(data => {
    entry.expires = Date.now() + (data.errors?.length ? 60e3 : 5 * 60e3);
    return entry.result = data;
  }).finally(() => { delete entry.pending; });
  return entry.pending;
}

async function load(S, { force = false, comps = S.comps } = {}) {
  const results = await Promise.all(Object.keys(GAMES).map(game => {
    const ids = S.comps.filter(id => (COMPS[id].game || 'val') === game);
    if (!ids.some(id => comps.includes(id))) return { matches: [] };
    const read = game === 'fn'
      ? () => fn.matches({ comps: ids, startYear: S.startYear, F: { ...S.fortnite, logos: { ...S.fortnite.logos, ...Object.fromEntries(ids.filter(id => S.compMeta[id]?.logo).map(id => [id, S.compMeta[id].logo])) } } })
      : () => val.matches({ comps: ids, extra: S.extraKeywords, startYear: S.startYear });
    return cachedSchedule(S, game, read, force);
  }));
  return {
    matches: results.flatMap(data => data.matches).filter(m => comps.includes(m.comp)).sort((a, b) => a.startTime - b.startTime),
    errors: results.flatMap(data => data.errors || []),
    stale: results.some(data => data.stale),
  };
}
const byRaw = (data, raw) => data.matches.find(m => m.raw === String(raw));

// ---------- affichage ----------
const FLAG = { FR: '🇫🇷', EN: '🇬🇧' };
const star = (m, cfg) => (M.hasTeam(m, cfg.teams) ? '⭐ ' : '');
const stateLabel = m => (m.state === 'live' ? '🔴 En direct' : m.state === 'done' ? '📼 Rediffusion' : '⏳ ' + M.fmtDate(m.startTime));
function scoreLine(m) {
  const [a, b] = M.teamsOf(m);
  if (a.score == null || b.score == null) return '';
  return (a.win ? '✅ ' : '') + M.shortOf(a) + ' ' + a.score + ' - ' + b.score + ' ' + M.shortOf(b);
}
function describe(m, cfg) {
  if (m.solo) return [m.event.name, [m.teams[0].name, m.stage].filter(Boolean).join(' · '), M.fmtDate(m.startTime), '', m.state === 'done' ? 'Rediffusion de la session (sans spoiler).' : m.state === 'live' ? '🔴 Session en cours : lives Twitch disponibles.' : 'Les lives Twitch apparaissent ici au début de la session.'].join('\n');
  const [a, b] = M.teamsOf(m);
  return [a.name + ' contre ' + b.name, [m.event.name, m.stage, m.bestOf ? 'BO' + m.bestOf : ''].filter(Boolean).join(' · '), M.fmtDate(m.startTime), '',
    m.state === 'done' ? (cfg.score && scoreLine(m) ? scoreLine(m) : 'Rediffusion du match complet (sans spoiler).') : m.state === 'live' ? '🔴 Match en cours : lives Twitch disponibles.' : 'Les lives Twitch apparaissent ici au début du match.'].join('\n');
}

// ---------- adresses des images (générées à la demande) ----------
const posterOn = S => S.feat.posters && require('./poster').available();
const DESIGN = 8; // à augmenter quand le design des affiches change (force Stremio à recharger les images)
const ver = (m, cfg) => ['d' + DESIGN, m.state, m.startTime % 100000, cfg.score ? 1 : 0].join('-');
const img = (base, kind, m, cfg) => base + '/' + kind + '/' + m.raw + '.png?v=' + ver(m, cfg);

function matchMeta(m, cfg, S, origin) {
  const [a, b] = M.teamsOf(m), P = posterOn(S);
  return {
    id: M.key(m), type: 'movie', name: m.solo ? m.event.name + ' · ' + m.teams[0].name : star(m, cfg) + M.shortOf(a) + ' vs ' + M.shortOf(b), posterShape: P ? 'poster' : 'square',
    poster: P ? img(origin, 'poster', m, cfg) : a.logo || b.logo || undefined, background: P ? img(origin, 'bg', m, cfg) : undefined,
    description: describe(m, cfg), releaseInfo: m.state === 'live' ? '🔴 En direct' : M.fmtDate(m.startTime), genres: [m.event.name, m.stage, gameOf(m).name].filter(Boolean), released: new Date(m.startTime).toISOString(),
  };
}

// ---------- manifeste ----------
const COMPS = { intl: { name: '🌍 Masters & Champions', label: 'Masters & Champions' }, emea: { name: '🇪🇺 VCT EMEA', label: 'VCT EMEA' }, ewc: { name: '🏆 Esports World Cup', label: 'Esports World Cup' }, gc: { name: '💜 Game Changers', label: 'Game Changers' }, lolw: { name: '🌍 Worlds & MSI (LoL)', label: 'Worlds & MSI', game: 'lol' }, lec: { name: '🇪🇺 LEC (LoL)', label: 'LEC', game: 'lol' }, lolewc: { name: '🏆 Esports World Cup (LoL)', label: 'EWC (LoL)', game: 'lol' }, fnmajor: { name: '🎯 FNCS Majors et Solo (Fortnite)', label: 'FNCS Majors et Solo', game: 'fn' }, fnworld: { name: '🌍 Championnat du monde (Fortnite)', label: 'Global Championship', game: 'fn' }, fnewc: { name: '🏆 Esports World Cup (Fortnite)', label: 'EWC (Fortnite)', game: 'fn' } };
const GAMES = { val: { name: 'Valorant', host: 'https://valorantesports.com/fr-FR/', re: /valorant/i, dir: 'VALORANT', kw: /vct|valorant champions|masters|game changers|gc |ewc|world cup|esports world|champions|worlds|emea|watch ?party|co ?stream|costream/ }, lol: { name: 'League of Legends', host: 'https://lolesports.com/fr-FR', re: /league of legends/i, dir: 'League of Legends', kw: /lec|worlds|msi|first stand|lol esports|season finals|versus|spring|summer|playoffs|watch ?party|co ?stream|costream/ } };
GAMES.fn = { name: 'Fortnite', host: 'https://www.fortnite.com/competitive', re: /fortnite/i, dir: 'Fortnite', kw: /fncs|major|global championship|champion|ewc|esports world cup|tournament|tournoi|finals?|cash cup|watch ?party|co ?stream|costream|reaction/ };
const gameOf = m => GAMES[m.game] || GAMES.val;
const COMP_ORDER = ['intl', 'emea', 'ewc', 'gc', 'lolw', 'lec', 'lolewc', 'fnmajor', 'fnworld', 'fnewc'];
function catalogs(S, cfg) {
  const CN = S.catNames || {}, CM = S.compMeta || {};
  const cats = [{ type: 'movie', id: 'val-live', name: CN.live || '🔴 En direct & à venir' }];
  if (cfg.teams.length) cats.push({ type: 'movie', id: 'val-team', name: CN.team || '⭐ Mon équipe' });
  for (const c of COMP_ORDER) if (cfg.comps.includes(c)) cats.push({ type: 'series', id: 'val-c-' + c, name: (CM[c] && CM[c].name) || COMPS[c].name });
  if (S.feat.replays) cats.push({ type: 'movie', id: 'val-replays', name: CN.replays || '📼 Rediffusions' });
  return cats.map(cat => ({ ...cat, name: 'Esport · ' + cat.name }));
}

// ---------- catalogues ----------
async function catalog(type, id, S, cfg, origin) {
  const c = /^val-c-(\w+)$/.exec(id);
  const { matches: mine } = await load(S, { comps: c ? [c[1]] : cfg.comps });
  if (type === 'movie' && id === 'val-live') return M.upcomingList(mine, { upcoming: S.feat.upcoming }).map(m => matchMeta(m, cfg, S, origin));
  if (type === 'movie' && id === 'val-team') {
    const t = mine.filter(m => M.hasTeam(m, cfg.teams)), live = M.upcomingList(t, { upcoming: 40 }), done = M.doneList(t, S.feat.doneMax);
    return [...live, ...done].map(m => matchMeta(m, cfg, S, origin));
  }
  if (type === 'movie' && id === 'val-replays') return S.feat.replays ? M.doneList(mine, S.feat.doneMax).map(m => matchMeta(m, cfg, S, origin)) : [];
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
    description: [(CMe.name || (COMPS[e.comp] || {}).label) + ' · ' + dateRange(e), ...(CMe.desc ? [CMe.desc] : []), n + ' matchs · ' + (lv ? '🔴 ' + lv + ' en direct · ' : '') + done + ' terminés · ' + up + ' à venir' + (mine ? ' · ⭐ ' + mine + ' pour ton équipe' : ''), '',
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
// chaînes surveillées + co-streamers des équipes qui jouent ce match
function channelsFor(m, S, cfg) {
  const base = siteLib.channelsOf(S).filter(c => (c.game || 'val') === (m.game || 'val')).map(c => ({ ...c })), tc = siteLib.teamChannelsOf(S), by = new Map(base.map(c => [c.login, c]));
  for (const t of M.teamsOf(m)) for (const c of tc[up(t.code)] || []) {
    const cur = by.get(c.login) || { login: c.login, label: c.label, lang: c.lang, role: 'Co-stream' };
    cur.team = up(t.code); cur.label = c.label || cur.label; by.set(c.login, cur);
  }
  for (const login of m.channels || []) if (!by.has(login)) by.set(login, { login, label: login, lang: 'EN', role: 'Co-stream', game: 'fn' });
  if (m.game === 'fn') { // Fortnite : co-streamers habituels (dashboard) et joueurs choisis par le spectateur
    for (const c of (S.fortnite || {}).suggest || []) { const cur = by.get(c.login) || { login: c.login, label: c.label, lang: c.lang, role: 'Co-stream', game: 'fn' }; cur.trusted = true; by.set(c.login, cur); }
    const mine = (cfg?.teams || []).map(M.norm);
    for (const x of S.fortnite.structures) if (mine.includes(M.norm(x.name))) for (const c of x.channels || []) { const cur = by.get(c.login) || { login: c.login, label: c.label, lang: c.lang, role: 'Co-stream', game: 'fn' }; cur.player = true; cur.struct = x.name; by.set(c.login, cur); }
  }
  return [...by.values()];
}
const dur = parts => { let t = 0; for (const p of parts) { if (p.e == null) return 0; t += p.e - p.s; } return t; };
const fmtDur = s => { const h = Math.floor(s / 3600), mn = Math.round((s % 3600) / 60); return h ? h + ' h ' + String(mn).padStart(2, '0') : mn + ' min'; };
async function liveSources(m, cfg, S, playbackUrl) {
  const chans = channelsFor(m, S, cfg), favs = cfg.teams.map(M.norm);
  let st = {}; try { st = await tw.liveStatus(chans.map(c => c.login)); } catch { st = {}; }
  const lang = cfg.lang === 'all' ? 'FR' : cfg.lang;
  // Un live n'est proposé que s'il diffuse vraiment ce match : jeu Valorant, et (sauf chaîne officielle ou co-stream d'une des équipes) un titre qui parle du match.
  const nrm = x => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(), teams = M.teamsOf(m).filter(t => t.code && t.code !== 'TBD'), ev = nrm((m.event && m.event.name) || '');
  const words = new Set(); teams.forEach(t => { if (nrm(t.code).length >= 2) words.add(nrm(t.code)); if (nrm(t.name).length >= 3) words.add(nrm(t.name)); });
  const favoriteCodes = new Set(teams.filter(t => favs.includes(M.norm(t.name)) || favs.includes(M.norm(t.code))).map(t => up(t.code)));
  const G = gameOf(m), kw = G.kw;
  const about = title => { const t = ' ' + nrm(title) + ' '; return [...words].some(w => t.includes(' ' + w + ' ') || (w.length >= 4 && t.includes(w))) || kw.test(t) || false; };
  // Lives trouvés automatiquement : annuaire Twitch (titre qui cite les équipes) + chaînes listées sur Liquipedia
  let found = [];
  if (S.feat.discover) { try { found = await disc.discover(m, teams, kw, chans.map(c => c.login), { twitch: true, liquipedia: true, game: m.game || 'val' }); } catch { found = []; } }
  const live = chans.filter(c => st[c.login] && st[c.login].live && G.re.test(st[c.login].game || '') && (c.role === 'Officiel' || c.team || c.trusted || c.player || about(st[c.login].title)))
    .map(c => ({ ...c, ...st[c.login], label: c.label, lang: c.lang, role: c.role, team: c.team, trusted: c.trusted, player: c.player, fav: !!c.player || favoriteCodes.has(c.team) }))
    .concat(found.map(f => ({ login: f.login, label: f.name, lang: /^fr/i.test(f.lang) ? 'FR' : 'EN', role: 'Trouvé', found: f.found, viewers: f.viewers, game: f.game, title: f.title, team: '', fav: false })));
  const score = c => (c.fav ? 0 : 4) + (c.lang === lang ? 0 : 2) + (c.team ? 0 : 1);
  const list = live.filter(c => cfg.lang === 'all' || c.lang === cfg.lang || c.role === 'Officiel' || c.team || c.found || c.trusted || c.player).sort((a, b) => score(a) - score(b) || (a.role === 'Officiel' ? 0 : 1) - (b.role === 'Officiel' ? 0 : 1) || b.viewers - a.viewers);
  return list.filter(c => tw.LOGIN_RE.test(c.login)).map(c => ({
    name: '🔴 LIVE\n' + c.label,
    title: [(FLAG[c.lang] || '') + ' ' + (c.team ? 'Co-stream ' + c.team : c.found ? 'Co-stream ' + (c.found === 'liquipedia' ? '📚 Liquipedia' : '🔎 titre') : c.role), '👁 ' + M.fmtN(c.viewers) + (c.game ? ' · 🎮 ' + c.game.slice(0, 14) : ''), c.fav ? (c.player ? '⭐ ' + (c.struct || 'Ta structure') : '⭐ Ton équipe') : ''].filter(Boolean).join('\n'),
    url: playbackUrl(c.login),
  }));
}

// Rediffusions : vidéos officielles de chaque manche (API valorantesports.com), sinon archives des chaînes qui ont diffusé le match.
const repCache = new Map();
async function replaysOf(m, S) {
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
  let list = reps.filter(r => r.lang === 'FR' || r.lang === 'EN'); if (!list.length) list = reps;
  list = list.filter(r => cfg.lang === 'all' || r.lang === cfg.lang || r.src === 'officiel' || !list.some(x => x.lang === cfg.lang)).sort((a, b) => (a.lang === lang ? 0 : 1) - (b.lang === lang ? 0 : 1) || (a.src === 'officiel' ? 0 : 1) - (b.src === 'officiel' ? 0 : 1));
  const out = [];
  for (const r of list) {
    const flag = FLAG[r.lang] || '🌐';
    if (r.parts.length) { const d = dur(r.parts); out.push({ name: '📼 REPLAY\n' + r.lang, title: [flag + ' ' + r.label, '🎞 Match complet' + (d ? ' · ' + fmtDur(d) : ''), r.src === 'officiel' ? '✅ Source officielle' : '📺 Archive' + (r.team ? ' · ' + r.team : '')].join('\n'), url: replayUrl(r.parts) }); }
    (r.yt || []).forEach(y => out.push({ name: '▶️ YOUTUBE\n' + r.lang, title: [flag + ' ' + r.label, mapsLabel(y.games, r.yt.length), '✅ Source officielle'].join('\n'), ytId: y.id }));
  }
  return out.slice(0, 8);
}

async function streams(id, S, cfg, { playbackUrl, replayUrl }) {
  const data = await load(S, { comps: cfg.comps }), raw = M.parseKey(id), m = raw && byRaw(data, raw);
  if (!m) return [];
  const out = [];
  const near = Math.abs(Date.now() - m.startTime) < 6 * 3600e3;
  if (S.feat.live && (m.state === 'live' || (m.state === 'upcoming' && near))) out.push(...await liveSources(m, cfg, S, playbackUrl));
  if (S.feat.replays && m.state === 'done') out.push(...replaySources(cfg, await replaysOf(m, S), replayUrl));
  if (!out.length) {
    if (m.state === 'done') out.push({ name: '📼 BIENTÔT\nRediffusion', title: ['Pas encore publiée.', 'Elle apparaît ici dès que', 'la vidéo est en ligne.'].join('\n'), externalUrl: gameOf(m).host });
    else {
      const plan = channelsFor(m, S).filter(c => c.team).map(c => c.label);
      out.push({ name: '⏳ À VENIR\n' + M.fmtHour(m.startTime), title: ['Début ' + M.fmtDate(m.startTime), 'Les lives Twitch arrivent', 'ici au début du match.', plan.length ? '📡 Co-stream : ' + plan.slice(0, 3).join(', ') : ''].filter(Boolean).join('\n'), externalUrl: gameOf(m).host });
    }
  }
  return out;
}

module.exports = { reset, load, byRaw, catalogs, catalog, meta, streams, posterOn, eventByKey, COMPS };
