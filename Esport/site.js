'use strict';
// Réglages de la section Esport, indépendants de ceux de TwitchIO.
const store = require('../lib/store');
const prefs = require('./prefs');
const CHANNELS = require('./channels');
const { parisToMs } = require('./model');

const DEF = {
  enabled: false,
  feat: { live: true, discover: true, replays: true, posters: true, upcoming: 24, doneMax: 60 },
  comps: prefs.RL_COMPS.map(c => c.id), // sélection initiale des nouveaux serveurs
  extraKeywords: [],                   // mots-clés de ligues en plus (ex. « showmatch »)
  channels: null,                      // liste de chaînes Twitch qui remplace celle par défaut : [{ login, label, lang, role }]
  teamChannels: { KC: [{ login: 'kamet0', label: 'Kameto', lang: 'FR' }], M8: [{ login: 'squeezie', label: 'Squeezie', lang: 'FR' }, { login: 'gotaga', label: 'Gotaga', lang: 'FR' }] }, // co-streamers par équipe : { CODE: [{ login, label, lang }] }
  fortnite: { patterns: {}, regions: [], events: [], stats: true, logos: {}, structures: [], suggest: [{ login: 'leothecrack', label: 'Leothecrack', lang: 'FR' }] },  // Fortnite : motifs des compétitions, régions gardées, événements ajoutés à la main
  teams: null,                         // liste d'équipes proposées qui remplace celle par défaut : [{ code, name }]
  startYear: 2026,
  channelsV: 0,                        // version de la liste de chaînes par défaut déjà proposée (voir channels.js)
};
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
const int = (v, a, b, d) => { const n = Math.round(Number(v)); return n >= a && n <= b ? n : d; };

function clean(o = {}) {
  const f = o.feat && typeof o.feat === 'object' ? o.feat : {}, D = DEF.feat, b = k => (f[k] === undefined ? D[k] : f[k] !== false);
  const c = {
    enabled: o.enabled === true,
    feat: { live: b('live'), discover: b('discover'), replays: b('replays'), posters: b('posters'),
      upcoming: int(f.upcoming, 6, 60, D.upcoming), doneMax: int(f.doneMax, 10, 200, D.doneMax) },
    comps: Array.isArray(o.comps) ? prefs.COMP_IDS.filter(id => o.comps.includes(id)) : [...DEF.comps],
    extraKeywords: Array.isArray(o.extraKeywords) ? o.extraKeywords.map(x => str(x, 30).toLowerCase()).filter(Boolean).slice(0, 12) : [],
    channels: null, teams: null, teamChannels: null, startYear: int(o.startYear, 2020, 2100, DEF.startYear), channelsV: int(o.channelsV, 0, 1000, 0),
  };
  if (o.teamChannels && typeof o.teamChannels === 'object' && !Array.isArray(o.teamChannels)) {
    const t = Object.create(null);
    for (const [code, list] of Object.entries(o.teamChannels).slice(0, 80)) {
      const k = str(code, 8).toUpperCase(); if (!/^[A-Z0-9_-]+$/.test(k) || !Array.isArray(list)) continue;
      const l = list.map(x => ({ login: str(x && x.login, 25).toLowerCase().replace(/^@/, ''), label: str(x && x.label, 30), lang: CHANNELS.LANGS.includes(x && x.lang) ? x.lang : 'FR' })).filter(x => /^[a-z0-9_]{3,25}$/.test(x.login)).slice(0, 8);
      if (l.length) t[k] = l.map(x => ({ ...x, label: x.label || x.login }));
    }
    c.teamChannels = t;
  } else c.teamChannels = JSON.parse(JSON.stringify(DEF.teamChannels));
  if (Array.isArray(o.channels)) {
    const ch = o.channels.map(x => ({ login: str(x && x.login, 25).toLowerCase().replace(/^@/, ''), label: str(x && x.label, 30), lang: CHANNELS.LANGS.includes(x && x.lang) ? x.lang : 'EN', role: x && x.role === 'Officiel' ? 'Officiel' : 'Co-stream', game: ['lol', 'fn', 'rl'].includes(x && x.game) ? x.game : 'val', off: !!(x && x.off) })).filter(x => /^[a-z0-9_]{3,25}$/.test(x.login)).slice(0, 40);
    // Corrige les pseudos Rocket League erronés déjà enregistrés, sans créer de doublon.
    const fixed = ch.map(x => x.game === 'rl' && Object.hasOwn(CHANNELS.FIXED, x.login) ? { ...x, login: CHANNELS.FIXED[x.login] } : x)
      .filter((x, i, all) => x.login && all.findIndex(y => y.game === x.game && y.login === x.login) === i);
    if (fixed.length) c.channels = fixed.map(x => ({ ...x, label: x.label || x.login }));
  }
  { // noms, descriptions et logos des compétitions + noms des catalogues généraux (réglés dans l'onglet Jeux)
    const cm = {}, src = o.compMeta && typeof o.compMeta === 'object' && !Array.isArray(o.compMeta) ? o.compMeta : {};
    for (const id of prefs.COMP_IDS) { const x = src[id]; if (!x || typeof x !== 'object') continue; const v = { name: str(x.name, 40), desc: str(x.desc, 200), logo: /^https:\/\//.test(str(x.logo, 300)) ? str(x.logo, 300) : '' }; if (v.name || v.desc || v.logo) cm[id] = v; }
    c.compMeta = cm;
    const cn = {}, sn = o.catNames && typeof o.catNames === 'object' ? o.catNames : {};
    for (const k of ['live', 'team', 'replays']) { const v = str(sn[k], 40); if (v) cn[k] = v; }
    c.catNames = cn;
  }
  { // Fortnite
    const F = o.fortnite && typeof o.fortnite === 'object' ? o.fortnite : {}, pat = {};
    for (const k of ['fnmajor', 'fnworld', 'fnewc']) { const v = str(F.patterns && F.patterns[k], 80); if (v) { try { new RegExp(v); pat[k] = v; } catch { /* motif invalide */ } } }
    const ev = (Array.isArray(F.events) ? F.events : []).slice(0, 30).map(e => ({
      id: str(e && e.id, 40) || Math.random().toString(36).slice(2, 8), comp: ['fnmajor', 'fnworld', 'fnewc'].includes(e && e.comp) ? e.comp : 'fnmajor', name: str(e && e.name, 60), logo: /^https:\/\//.test(e && e.logo || '') ? str(e.logo, 300) : '',
      channels: (Array.isArray(e && e.channels) ? e.channels : []).map(x => str(x, 25).toLowerCase().replace(/^@/, '')).filter(x => /^[a-z0-9_]{3,25}$/.test(x)).slice(0, 8),
      sessions: (Array.isArray(e && e.sessions) ? e.sessions : []).slice(0, 30).filter(s => str(s?.start, 25)).map((s, i) => ({
        id: /^[\w-]{1,24}$/.test(s.id || '') ? String(s.id) : String(i), name: str(s.name, 40), stage: str(s.stage, 30), start: str(s.start, 25), end: str(s.end, 25),
      })),
    })).filter(e => e.name && e.sessions.length);
    const logos = {}; for (const k of ['fnmajor', 'fnworld', 'fnewc']) { const v = str(F.logos && F.logos[k], 300); if (/^https:\/\//.test(v)) logos[k] = v; }
    const sg = F.suggest === undefined ? DEF.fortnite.suggest : (Array.isArray(F.suggest) ? F.suggest : []).slice(0, 20).map(x => ({ login: str(x && x.login, 25).toLowerCase().replace(/^@/, ''), label: str(x && x.label, 30), lang: x && x.lang === 'EN' ? 'EN' : 'FR' })).filter(x => /^[a-z0-9_]{3,25}$/.test(x.login)).map(x => ({ ...x, label: x.label || x.login }));
    const stc = F.structures === undefined ? DEF.fortnite.structures : (Array.isArray(F.structures) ? F.structures : []).slice(0, 30).map(x => ({ name: str(x && x.name, 40), logo: /^https:\/\//.test(str(x && x.logo, 300)) ? str(x.logo, 300) : '', channels: (Array.isArray(x && x.channels) ? x.channels : []).slice(0, 8).map(h => ({ login: str(h && h.login, 25).toLowerCase().replace(/^@/, ''), label: str(h && h.label, 30), lang: h && h.lang === 'EN' ? 'EN' : 'FR' })).filter(h => /^[a-z0-9_]{3,25}$/.test(h.login)).map(h => ({ ...h, label: h.label || h.login })) })).filter(x => x.name);
    c.fortnite = { logos, suggest: sg, structures: stc, patterns: pat, regions: (Array.isArray(F.regions) ? F.regions : []).map(x => str(x, 8).toUpperCase()).filter(x => /^[A-Z]{2,6}$/.test(x)).slice(0, 10), events: ev, stats: F.stats !== false };
  }
  if (Array.isArray(o.teams)) {
    const t = o.teams.map(x => ({ code: str(x && x.code, 8), name: str(x && x.name, 40), games: Array.isArray(x && x.games) ? x.games.filter(g => ['val', 'lol', 'rl'].includes(g)) : [] })).filter(x => x.name).slice(0, 60);
    if (t.length) c.teams = t;
  }
  return c;
}
// Ajoute les chaînes d’un nouveau jeu aux listes de chaînes personnalisées existantes.
const channelsAll = S => {
  const custom = S?.channels;
  if (!custom) return CHANNELS;
  const games = new Set(custom.map(c => c.game)), known = new Set(custom.map(c => c.game + ':' + c.login)), seen = S.channelsV || 0;
  const added = CHANNELS.filter(c => (c.since || 0) > seen && games.has(c.game) && !known.has(c.game + ':' + c.login));
  return custom.concat(added, CHANNELS.filter(c => c.game !== 'val' && !games.has(c.game)));
};
const teamChannelsOf = S => (S && S.teamChannels) || DEF.teamChannels;

// Casteurs proposés d'office pour une équipe : ceux du dashboard (tous jeux), puis ceux connus pour ce jeu.
function teamCasters(S, game, code) {
  const k = String(code || '').toUpperCase();
  const list = [...(teamChannelsOf(S)[k] || []), ...(CHANNELS.TEAM[game]?.[k] || [])];
  return [...new Map(list.map(c => [c.login, c])).values()];
}

const KEY = 'esport:settings';
const defaults = clean();
let cachedRaw, cachedSettings = defaults;
function load() {
  const raw = store.peek(KEY);
  if (raw !== cachedRaw) {
    try { cachedSettings = raw ? clean(JSON.parse(raw)) : defaults; } catch { cachedSettings = defaults; }
    cachedRaw = raw;
  }
  return cachedSettings;
}

async function save(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Réglages Esport invalides.');
  if (patch.fortnite && Object.hasOwn(patch.fortnite, 'events')) {
    const events = patch.fortnite.events;
    if (!Array.isArray(events) || events.length > 30) throw new Error('30 événements Fortnite maximum.');
    const ids = new Set();
    for (const event of events) {
      const id = str(event?.id, 40), name = str(event?.name, 60), sessions = event?.sessions;
      if (!name || !Array.isArray(sessions) || !sessions.length || sessions.length > 30) throw new Error('Renseigne un nom et au moins une session par événement Fortnite.');
      if (id && ids.has(id)) throw new Error('Deux événements Fortnite ont le même identifiant.');
      if (id) ids.add(id);
      const sessionIds = new Set();
      for (let i = 0; i < sessions.length; i++) {
        const session = sessions[i], sid = /^[\w-]{1,24}$/.test(session?.id || '') ? String(session.id) : String(i);
        const start = parisToMs(str(session?.start, 25)), end = parisToMs(str(session?.end, 25));
        if (sessionIds.has(sid)) throw new Error('Deux sessions ont le même identifiant pour « ' + name + ' ».');
        sessionIds.add(sid);
        if (start === null || (session?.end && (end === null || end <= start))) throw new Error('Vérifie les dates des sessions de « ' + name + ' ». La fin doit suivre le début.');
      }
    }
  }
  const current = load();
  if (Object.hasOwn(patch, 'channels')) patch = { ...patch, channelsV: CHANNELS.VERSION };
  const settings = clean({ ...current, ...patch, feat: { ...current.feat, ...patch.feat }, fortnite: { ...current.fortnite, ...patch.fortnite } });
  await store.setKey(KEY, JSON.stringify(settings));
  return load();
}

module.exports = { load, save, clean, channelsAll, teamChannelsOf, teamCasters };
