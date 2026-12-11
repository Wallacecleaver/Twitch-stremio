'use strict';
// Page /Esport : chaque compte choisit ses jeux, tournois, équipes et casteurs, puis installe un manifest Esport personnel.
// Les lives et rediffusions passent par le profil TwitchIO lié (qualité, anti-pub, compte Twitch).
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const store = require('../lib/store');
const site = require('./site');
const prefs = require('./prefs');
const M = require('./model');
const tw = require('./twitch');
const pages = require('./pages');
const CHANNELS = require('./channels');
const rlTeams = require('./rlteams');

const KEY_RE = /^[A-Za-z0-9_-]{32}$/;
const LOGIN_RE = /^[a-z0-9_]{3,25}$/;
const COMP_GAME = Object.fromEntries(prefs.COMPS.map(c => [c.id, c.game || 'val']));
const GAME_IDS = ['lol', 'val', 'rl', 'fn'];
const PAGE_SIZE = 30;
const NO_STORE = { 'Cache-Control': 'no-store' };

// La page /Esport est toujours active, avec toutes les compétitions : l'interrupteur et la sélection du dashboard
// ne concernent que les catalogues Esport du manifest TwitchIO. Les autres réglages du dashboard restent appliqués.
// Une seule copie par version des réglages : le cache des calendriers est lié à cet objet.
const opened = new WeakMap();
function settings() {
  const S = site.load();
  if (!opened.has(S)) opened.set(S, { ...S, enabled: true, comps: [...prefs.COMP_IDS] });
  return opened.get(S);
}

// ---------- stockage ----------
const accountKey = id => 'esportw:a:' + id;
const linkKey = key => 'esportw:k:' + key;
function read(accountId) {
  try { return JSON.parse(store.peek(accountKey(accountId))) || {}; } catch { return {}; }
}
const write = (accountId, record) => store.setKey(accountKey(accountId), JSON.stringify(record));

const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>"]/g, '').trim().slice(0, n);
const teamKey = (game, team) => game + ':' + (team.code && team.code !== 'TBD' ? team.code : M.norm(team.name)).toUpperCase();
const caster = c => {
  const login = clean(c?.login, 25).toLowerCase().replace(/^@/, '');
  return LOGIN_RE.test(login) ? { login, label: clean(c.label, 30) || login, lang: CHANNELS.LANGS.includes(c.lang) ? c.lang : 'FR' } : null;
};

// { follow: { <compétition>: [{ name, code, key }] }, casters: { <jeu:CODE>: [{ login, label, lang }] }, score }
function normalizeChoice(input) {
  const follow = {}, casters = {};
  for (const id of prefs.COMP_IDS) {
    const list = input?.follow?.[id];
    if (!Array.isArray(list)) continue;
    const teams = new Map();
    for (const t of list.slice(0, 12)) {
      const team = { name: clean(t?.name, 40), code: clean(t?.code, 10) };
      if (!team.name) continue;
      team.key = teamKey(COMP_GAME[id], team);
      teams.set(team.key, team);
      const picked = input.casters?.[team.key];
      if (Array.isArray(picked)) casters[team.key] = picked.slice(0, 10).map(caster).filter(Boolean);
    }
    follow[id] = [...teams.values()];
  }
  return { follow, casters, score: input?.score === true };
}

// Réglages au format attendu par le moteur Esport.
function cfgOf(S, choice = {}) {
  const follow = choice.follow || {};
  const comps = S.comps.filter(id => follow[id]);
  return {
    enabled: S.enabled && comps.length > 0, comps, follow, casters: choice.casters || {}, lang: 'all', score: choice.score === true,
    teams: [...new Set(comps.flatMap(id => follow[id].flatMap(t => [t.name, t.code])).filter(Boolean))],
  };
}
// Fortnite n'a pas de « A contre B » : suivre une structure revient à suivre les sessions de la compétition.
const isMine = (m, cfg) => {
  const teams = cfg.follow[m.comp] || [];
  return m.solo ? teams.length > 0 : M.hasTeam(m, teams.flatMap(t => [t.name, t.code]).filter(Boolean));
};

// ---------- page et API ----------
let html;
function page(SS, escH) {
  html ||= fs.readFileSync(path.join(__dirname, 'pages', 'web.html'), 'utf8');
  return html.replace(/\{\{NAME\}\}/g, () => escH(SS.name)).replace('/*{{LOGOS}}*/', () => pages.gameLogos());
}

// Page de connexion : celle des alertes (mêmes comptes), avec l'image et les textes Esport.
const LOGIN_TEXTS = [
  ['/alerte-compte.webp', '/esport-compte.webp'],
  // Téléphone : bandeau plus haut pour que le titre ne recouvre pas le mot « ESPORT » de l'écran.
  ['</style>', '@media(max-width:760px) { .scene { min-height:262px; } }\n@media(max-width:360px) { .scene { min-height:215px; } }\n</style>'],
  ['<title>Connexion · {{NAME}}</title>', '<title>Connexion Esport · {{NAME}}</title>'],
  ['<h2>Tes chaînes, partout.</h2><p>Retrouve ta liste sur tes appareils et reçois les alertes de live sur Telegram.</p>',
    '<h2>Tes équipes, en direct.</h2><p>Choisis tes tournois et tes casteurs, puis retrouve chaque match dans Stremio.</p>'],
  ['aria-label="Compte Alertes"', 'aria-label="Compte Esport"'],
  ['Connecte-toi à ton compte Alertes.', 'Un seul compte pour Esport et les alertes.'],
  ['/alerte/connexion', '/Esport'],
  ['href="/alerte">Accéder à mes alertes', 'href="/Esport">Accéder à Esport'],
];
const loginPage = source => LOGIN_TEXTS.reduce((out, [from, to]) => out.replaceAll(from, () => to), source);

function games(S) {
  const { GAMES } = require('./addon');
  return GAME_IDS.map(id => ({
    id, name: GAMES[id].name,
    comps: prefs.COMPS.filter(c => (c.game || 'val') === id).map(c => ({
      id: c.id, name: S.compMeta[c.id]?.name || c.name, desc: S.compMeta[c.id]?.desc || c.desc, logo: S.compMeta[c.id]?.logo || '',
    })),
  }));
}

async function state(account, pseudoOf) {
  const S = settings(), record = read(account.id);
  const pseudo = record.profileId ? await pseudoOf(record.profileId) : '';
  return {
    ok: true, account: account.name, games: games(S), choice: record.choice || { follow: {}, casters: {}, score: false },
    linked: pseudo ? { pseudo } : null, manifest: pseudo && record.choice ? '/e/' + record.key + '/manifest.json' : '',
  };
}

// Photos Twitch des casteurs proposés : un échec laisse simplement les initiales.
const avatarsOf = (...lists) => tw.avatars(lists.flat().map(c => c.login)).catch(() => ({}));

// Saison en cours : les circuits démarrent en fin d'année (le Kick-Off 2027 se joue en décembre 2026).
const seasonOf = (now = Date.now()) => { const d = new Date(now); return d.getUTCFullYear() + (d.getUTCMonth() >= 10 ? 1 : 0); };
// Terminé et d'une saison précédente : ni direct ni match à venir, et millésime dépassé.
const isPast = (event, season) => !event.live && !event.matches.some(m => m.state === 'upcoming')
  && Number(/\b(20\d\d)\b/.exec(event.event.name)?.[1] || event.year) < season;

// « M'alerter quand c'est dispo » : tournois sans date attendus par chaque compte.
const WAIT_KEY = 'esportweb:attente';
const waiting = () => { try { return JSON.parse(store.peek(WAIT_KEY)) || {}; } catch { return {}; } };
const waitingOf = accountId => waiting()[accountId] || [];
async function setNotify(accountId, comp, on) {
  if (!COMP_GAME[comp]) return { error: 'Tournoi inconnu.' };
  const all = waiting(), list = (all[accountId] || []).filter(id => id !== comp);
  if (on) list.push(comp);
  if (list.length) all[accountId] = list; else delete all[accountId];
  await store.setKey(WAIT_KEY, JSON.stringify(all));
  return { ok: true, notify: list };
}

// Prévient dès qu'un tournoi attendu a des matchs au calendrier. Une alerte non remise sera retentée.
let checking = false;
async function checkNotify(send) {
  const comps = [...new Set(Object.values(waiting()).flat())].filter(id => COMP_GAME[id]);
  if (checking || !comps.length) return 0;
  checking = true;
  let sent = 0;
  try {
    const season = seasonOf();
    for (const game of new Set(comps.map(id => COMP_GAME[id]))) {
      let cards;
      try { cards = await overview(game); } catch { continue; }
      for (const comp of comps.filter(id => cards.comps?.[id])) {
        const info = prefs.COMPS.find(c => c.id === comp);
        for (const accountId of Object.keys(waiting()).filter(id => waitingOf(id).includes(comp))) {
          const delivered = await send(accountId, {
            title: '🏆 ' + info.name + ' est dispo',
            body: cards.comps[comp].event + ' : le calendrier ' + season + ' est publié. Choisis tes équipes sur la page Esport.',
            path: '/Esport', button: 'Choisir mes équipes', tag: comp,
          });
          if (!delivered) continue;
          sent++;
          await setNotify(accountId, comp, false);
        }
      }
    }
  } finally { checking = false; }
  return sent;
}

// Visuel, état et équipes de chaque tournoi d'un jeu, pour les cartes de la page.
async function overview(game) {
  const S = settings();
  if (!GAME_IDS.includes(game)) return { error: 'Jeu inconnu.' };
  const comps = S.comps.filter(id => COMP_GAME[id] === game);
  const data = await require('./addon').load(S, { comps });
  const now = Date.now(), season = seasonOf(now);
  return {
    ok: true, season, comps: Object.fromEntries(comps.flatMap(comp => {
      const event = M.eventsOf(data.matches, comp).find(e => !isPast(e, season));
      if (!event) return []; // rien pour cette saison : la page l'indique, sans visuels de l'an passé
      const next = event.matches.find(m => m.state === 'upcoming' && m.startTime > now);
      const crests = [...new Set(event.matches.flatMap(m => (m.solo ? [] : m.teams.map(t => t?.logo))).filter(Boolean))];
      return [[comp, {
        event: event.event.name, art: S.compMeta[comp]?.logo || event.event.logo || '', live: event.live,
        // Pour classer les cartes : en direct, puis à venir, puis terminé.
        rank: event.live ? 0 : event.matches.some(m => m.state === 'upcoming') ? 1 : 2, when: event.focus,
        next: next ? next.startTime : 0, crests: crests.slice(0, 6), more: Math.max(0, crests.length - 6),
      }]];
    })),
  };
}

// Équipes d'une compétition : celles des éditions en cours ou à venir, sinon de la dernière édition connue.
async function teams(comp) {
  const S = settings();
  if (!S.comps.includes(comp)) return { error: 'Compétition inconnue.' };
  const game = COMP_GAME[comp];
  const channels = site.channelsAll(S).filter(c => (c.game || 'val') === game && !c.off);
  const suggestions = channels.filter(c => c.role !== 'Officiel').map(c => ({ login: c.login, label: c.label, lang: c.lang }));
  const official = channels.filter(c => c.role === 'Officiel').map(c => ({ login: c.login, label: c.label, lang: c.lang }));
  if (game === 'fn') {
    const list = S.fortnite.structures.map(x => ({ name: x.name, code: '', logo: x.logo, casters: x.channels || [] }));
    return { ok: true, teams: list.map(t => ({ ...t, key: teamKey(game, t) })), editions: [], suggestions, official, avatars: await avatarsOf(suggestions, list.flatMap(t => t.casters)) };
  }
  const data = await require('./addon').load(S, { comps: [comp] });
  const events = M.eventsOf(data.matches, comp);
  const named = list => list.flatMap(e => e.matches.flatMap(m => m.teams)).filter(t => t?.name && t.code !== 'TBD' && !/^(tbd|à déterminer)$/i.test(t.name));
  let used = events.filter(e => e.matches.some(m => m.state === 'live' || m.state === 'upcoming'));
  const season = seasonOf();
  let note = '', list = named(used);
  if (!list.length) {
    const last = events.filter(e => named([e]).length).sort((a, b) => b.focus - a.focus)[0];
    used = last ? [last] : [];
    list = named(used);
    if (game === 'rl') {
      // Entre deux tournois : les clubs du circuit, plutôt que les engagés d'une ancienne édition.
      used = [];
      list = rlTeams.TEAMS.map(t => ({ name: t.name, code: t.code, logo: rlTeams.logoUrl(t.id) }));
      note = 'Les clubs du circuit RLCS. Les engagés de ce tournoi ne sont pas encore annoncés.';
    } else if (last && isPast(last, season)) note = 'Équipes de la dernière édition (' + last.event.name + '). Celles de ' + season + ' ne sont pas encore annoncées.';
  }
  const found = new Map();
  for (const t of list) {
    const key = teamKey(game, t);
    if (!found.has(key)) found.set(key, { key, name: t.name, code: t.code || '', logo: t.logo || '', casters: site.teamCasters(S, game, t.code).map(caster).filter(Boolean) });
    else if (!found.get(key).logo && t.logo) found.get(key).logo = t.logo;
  }
  // Rocket League : les équipes du circuit d'abord, par région, puis celles venues des qualifications.
  if (game === 'rl') for (const t of found.values()) t.region = rlTeams.find(t.name)?.region || '';
  const rank = t => game !== 'rl' ? 0 : t.region ? rlTeams.REGIONS.indexOf(t.region) : rlTeams.REGIONS.length;
  const avatars = await avatarsOf(suggestions, [...found.values()].flatMap(t => t.casters));
  return {
    ok: true, avatars, note, teams: [...found.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'fr')), editions: used.map(e => e.event.name).slice(0, 4),
    suggestions, official, error: data.errors.length && !data.matches.length ? 'Le calendrier de ce jeu ne répond pas pour le moment.' : '',
  };
}

async function link(accountId, profileId, pseudo) {
  const record = read(accountId);
  if (record.profileId !== profileId || !KEY_RE.test(record.key || '')) {
    if (record.key) await store.delKey(linkKey(record.key));
    record.key = randomBytes(24).toString('base64url');
  }
  record.profileId = profileId;
  await store.setKey(linkKey(record.key), accountId);
  await write(accountId, record);
  return { ok: true, linked: { pseudo }, manifest: record.choice ? '/e/' + record.key + '/manifest.json' : '' };
}

async function unlink(accountId) {
  const { key, choice } = read(accountId);
  if (key) await store.delKey(linkKey(key));
  await write(accountId, { choice });
  return { ok: true, linked: null, manifest: '' };
}

async function save(accountId, input) {
  const record = read(accountId);
  if (!record.profileId) return { error: 'Lie d’abord ton profil Stremio dans les paramètres.', needLink: true };
  const choice = normalizeChoice(input);
  if (!Object.keys(choice.follow).length) return { error: 'Suis au moins un tournoi.' };
  record.choice = choice;
  await write(accountId, record);
  return { ok: true, manifest: '/e/' + record.key + '/manifest.json' };
}

function byKey(key, active) {
  if (!KEY_RE.test(key || '')) return null;
  const accountId = store.peek(linkKey(key));
  if (!accountId || !active(accountId)) return null;
  const record = read(accountId);
  return record.key === key && record.profileId ? record : null;
}

// ---------- addon Stremio ----------
function manifest(record, { site: SS, origin, version, pseudo }) {
  const S = settings(), cfg = cfgOf(S, record.choice);
  const { GAMES } = require('./addon');
  const names = [...new Set(cfg.comps.map(id => GAMES[COMP_GAME[id]].name))];
  const genre = names.length > 1 ? [{ name: 'genre', isRequired: false, options: names }] : [];
  const skip = { name: 'skip', isRequired: false };
  const cat = (id, name, extra) => ({ type: 'movie', id, name, extra });
  // Les quatre catalogues sont toujours déclarés : changer d'équipe sur /Esport ne demande pas de réinstaller.
  const catalogs = [cat('esw-official', '📡 Esport · Direct officiel', genre), cat('esw-team', '⭐ Esport · Mes équipes', [...genre, skip])];
  if (S.feat.replays) catalogs.push(cat('esw-replays', '📼 Esport · Rediffusions', [...genre, skip]), cat('esw-myreplays', '⭐ Esport · Rediffs de mes équipes', [...genre, skip]));
  return {
    id: 'community.twitch.esport.web', version, name: SS.name + ' · Esport · ' + pseudo,
    description: 'Tes tournois, tes équipes et leurs casteurs. Modifie tes choix sur ' + origin + '/Esport.',
    logo: origin + '/logo.png?v=' + SS.logoV, types: ['movie'], resources: ['catalog', 'meta', 'stream'], idPrefixes: ['esw:'],
    catalogs, behaviorHints: { configurable: true },
  };
}

const matchMeta = (m, cfg, S, art) => {
  const meta = require('./addon').matchMeta(m, cfg, S, art);
  const mine = isMine(m, cfg) && !m.solo;
  return { ...meta, id: 'esw:m:' + m.raw, name: (mine ? '⭐ ' : '') + meta.name.replace(/^⭐ /, '') };
};

// Une fiche « Direct officiel » par tournoi suivi.
function officialMeta(comp, matches, S, art) {
  const addon = require('./addon');
  const event = M.eventsOf(matches, comp)[0];
  const label = S.compMeta[comp]?.name || addon.COMPS[comp].label;
  const live = !!event?.live;
  const next = event && M.upcomingList(event.matches, { upcoming: 1 })[0];
  const poster = event && addon.posterOn(S) ? art + '/poster/event/' + event.key + '.png?v=o' + (live ? 1 : 0) + '-' + event.matches.length : event?.event.logo || S.compMeta[comp]?.logo || undefined;
  return {
    id: 'esw:o:' + comp, type: 'movie', name: (live ? '🔴 ' : '') + label, poster, background: poster, posterShape: 'poster',
    releaseInfo: live ? '🔴 En direct' : next ? M.fmtDate(next.startTime) : 'Direct officiel',
    description: ['Le direct officiel du tournoi, avec les casteurs français et anglais.', event ? event.event.name : '',
      live ? '🔴 En cours.' : next ? 'Prochain match : ' + M.matchTitle(next) + ' · ' + M.fmtDate(next.startTime) : 'Aucun match annoncé pour le moment.'].filter(Boolean).join('\n'),
    genres: [addon.GAMES[COMP_GAME[comp]].name],
  };
}

async function officialStreams(comp, S, cfg, playbackUrl) {
  const addon = require('./addon');
  const game = COMP_GAME[comp], G = addon.GAMES[game];
  const { matches } = await addon.load(S, { comps: [comp] });
  const all = site.channelsAll(S).filter(c => (c.game || 'val') === game);
  const blocked = new Set(all.filter(c => c.off).map(c => c.login));
  const by = new Map(all.filter(c => !c.off && c.role === 'Officiel').map(c => [c.login, { ...c }]));
  for (const m of matches.filter(x => x.state === 'live')) for (const login of m.channels || []) {
    if (!by.has(login)) by.set(login, { login, label: login, lang: 'EN', role: 'Officiel' });
  }
  for (const team of cfg.follow[comp] || []) {
    for (const c of cfg.casters[team.key] || site.teamCasters(S, game, team.code)) {
      if (!by.has(c.login) && !blocked.has(c.login)) by.set(c.login, { ...c, role: 'Casteur', team: team.code || team.name });
    }
  }
  const status = await tw.liveStatus([...by.keys()], AbortSignal.timeout(4500)).catch(() => ({}));
  const flag = { FR: '🇫🇷', EN: '🇬🇧', ES: '🇪🇸', PT: '🇧🇷', SV: '🇸🇪', DE: '🇩🇪' };
  const live = [...by.values()].filter(c => status[c.login]?.live && G.re.test(status[c.login].game || ''))
    .map(c => ({ ...c, viewers: status[c.login].viewers, title: status[c.login].title }))
    .sort((a, b) => (a.role === 'Officiel' ? 0 : 1) - (b.role === 'Officiel' ? 0 : 1) || (a.lang === 'FR' ? 0 : 1) - (b.lang === 'FR' ? 0 : 1) || b.viewers - a.viewers);
  if (live.length) return live.map(c => ({
    name: '🔴 LIVE\n' + c.label,
    title: [(flag[c.lang] || '🌐') + ' ' + (c.role === 'Officiel' ? 'Officiel' : '⭐ Casteur ' + c.team), '👁 ' + M.fmtN(c.viewers), String(c.title || '').slice(0, 80)].filter(Boolean).join('\n'),
    url: playbackUrl(c.login),
  }));
  const next = M.upcomingList(matches, { upcoming: 1 })[0];
  return [{ name: '⏳ Hors direct', title: next ? 'Prochain match\n' + M.fmtDate(next.startTime) : 'Aucun direct officiel en cours.', externalUrl: next?.sourceUrl || G.host }];
}

async function catalog(id, S, cfg, art, extra) {
  const addon = require('./addon');
  const genre = extra.get('genre');
  const offset = /^\d{1,5}$/.test(extra.get('skip') || '') ? Number(extra.get('skip')) : 0;
  const comps = cfg.comps.filter(c => !genre || addon.GAMES[COMP_GAME[c]].name === genre);
  if (!comps.length) return [];
  const { matches } = await addon.load(S, { comps });
  if (id === 'esw-official') return offset ? [] : comps.map(c => officialMeta(c, matches, S, art)).sort((a, b) => b.name.startsWith('🔴') - a.name.startsWith('🔴'));
  const mine = id === 'esw-team' || id === 'esw-myreplays' ? matches.filter(m => isMine(m, cfg)) : matches;
  let list;
  if (id === 'esw-team') list = [...M.upcomingList(mine, { upcoming: 60 }), ...M.doneList(mine, S.feat.doneMax)];
  else if (S.feat.replays && (id === 'esw-replays' || id === 'esw-myreplays')) list = M.doneList(mine, S.feat.doneMax);
  else return [];
  return list.slice(offset, offset + PAGE_SIZE).map(m => matchMeta(m, cfg, S, art));
}

async function route(seg, ctx) {
  const { req, res, record, base, origin, maintenance, send, json } = ctx;
  const [resource, type, filename = ''] = seg;
  const S = settings(), cfg = cfgOf(S, record.choice);
  // Affiches et listes de lecture des rediffusions : mêmes routes que le module Esport.
  if (resource === 'esport') return require('./index').route(seg, { ...ctx, profile: cfg, settings: S });
  if (!['catalog', 'meta', 'stream'].includes(resource)) return false;
  const reply = payload => { json(res, payload, NO_STORE); return true; };
  const empty = () => reply(resource === 'catalog' ? { metas: [] } : resource === 'meta' ? { meta: null } : { streams: [] });
  if (type !== 'movie' || !cfg.enabled || maintenance || !['GET', 'HEAD'].includes(req.method)) return empty();
  const id = (seg.length === 4 ? seg[2] : filename).replace(/\.json$/, '');
  const art = origin + base + '/esport';
  try {
    const addon = require('./addon');
    if (resource === 'catalog') {
      const extras = seg.length === 4 ? new URL(req.url, 'http://x').pathname.split('/').pop().replace(/\.json$/, '') : '';
      return reply({ metas: await catalog(id, S, cfg, art, new URLSearchParams(extras)) });
    }
    const official = /^esw:o:([a-z]+)$/.exec(id)?.[1];
    const raw = /^esw:m:([\w-]{1,120})$/.exec(id)?.[1];
    const playbackUrl = login => origin + base + '/p/' + login + '.m3u8';
    if (official && cfg.comps.includes(official)) {
      if (resource === 'meta') return reply({ meta: officialMeta(official, (await addon.load(S, { comps: [official] })).matches, S, art) });
      return reply({ streams: S.feat.live ? await officialStreams(official, S, cfg, playbackUrl) : [] });
    }
    if (!raw) return empty();
    if (resource === 'meta') {
      const m = addon.byRaw(await addon.load(S, { comps: cfg.comps }), raw);
      return m ? reply({ meta: matchMeta(m, cfg, S, art) }) : empty();
    }
    const seal = require('../lib/seal');
    const streams = await addon.streams('val:m:' + raw, S, cfg, {
      playbackUrl,
      replayUrl: parts => seal.available() ? art + '/replay/' + seal.seal(JSON.stringify({ kind: 'esport-replay', scope: base, expires: Date.now() + 6 * 3600e3, parts: parts.slice(0, 8) })) + '.m3u8' : '',
    });
    return reply({ streams: streams.filter(s => s.url || s.ytId || s.externalUrl) });
  } catch {
    store.log({ k: 'erreur', ou: 'Esport · ' + resource, msg: 'Source indisponible' });
    return empty();
  }
}

module.exports = { page, loginPage, state, teams, overview, setNotify, waitingOf, checkNotify, link, unlink, save, byKey, manifest, route, normalizeChoice };
