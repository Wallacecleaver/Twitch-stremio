'use strict';
// Réglages de la section Esport, indépendants de ceux de TwitchIO.
const store = require('../lib/store');
const prefs = require('./prefs');
const CHANNELS = require('./channels');

const DEF = {
  enabled: false,
  feat: { live: true, discover: true, replays: true, posters: true, upcoming: 24, doneMax: 60 },
  comps: [...prefs.COMP_IDS],          // compétitions proposées à tous
  extraKeywords: [],                   // mots-clés de ligues en plus (ex. « showmatch »)
  channels: null,                      // liste de chaînes Twitch qui remplace celle par défaut : [{ login, label, lang, role }]
  teamChannels: { KC: [{ login: 'kamet0', label: 'Kameto', lang: 'FR' }] }, // co-streamers par équipe : { CODE: [{ login, label, lang }] }
  fortnite: { patterns: {}, regions: [], events: [], stats: true, logos: {}, structures: [], suggest: [{ login: 'leothecrack', label: 'Leothecrack', lang: 'FR' }] },  // Fortnite : motifs des compétitions, régions gardées, événements ajoutés à la main
  teams: null,                         // liste d'équipes proposées qui remplace celle par défaut : [{ code, name }]
  startYear: 2026,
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
    channels: null, teams: null, teamChannels: null, startYear: int(o.startYear, 2020, 2100, DEF.startYear),
  };
  if (o.teamChannels && typeof o.teamChannels === 'object' && !Array.isArray(o.teamChannels)) {
    const t = Object.create(null);
    for (const [code, list] of Object.entries(o.teamChannels).slice(0, 80)) {
      const k = str(code, 8).toUpperCase(); if (!/^[A-Z0-9_-]+$/.test(k) || !Array.isArray(list)) continue;
      const l = list.map(x => ({ login: str(x && x.login, 25).toLowerCase().replace(/^@/, ''), label: str(x && x.label, 30), lang: x && x.lang === 'EN' ? 'EN' : 'FR' })).filter(x => /^[a-z0-9_]{3,25}$/.test(x.login)).slice(0, 8);
      if (l.length) t[k] = l.map(x => ({ ...x, label: x.label || x.login }));
    }
    c.teamChannels = t;
  } else c.teamChannels = JSON.parse(JSON.stringify(DEF.teamChannels));
  if (Array.isArray(o.channels)) {
    const ch = o.channels.map(x => ({ login: str(x && x.login, 25).toLowerCase().replace(/^@/, ''), label: str(x && x.label, 30), lang: ['FR', 'EN'].includes(x && x.lang) ? x.lang : 'EN', role: x && x.role === 'Officiel' ? 'Officiel' : 'Co-stream', game: ['lol', 'fn'].includes(x && x.game) ? x.game : 'val', off: !!(x && x.off) })).filter(x => /^[a-z0-9_]{3,25}$/.test(x.login)).slice(0, 40);
    if (ch.length) c.channels = ch.map(x => ({ ...x, label: x.label || x.login }));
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
      sessions: (Array.isArray(e && e.sessions) ? e.sessions : []).slice(0, 30).map(s => ({ name: str(s && s.name, 40), stage: str(s && s.stage, 30), start: str(s && s.start, 25), end: str(s && s.end, 25) })).filter(s => s.start),
    })).filter(e => e.name && e.sessions.length);
    const logos = {}; for (const k of ['fnmajor', 'fnworld', 'fnewc']) { const v = str(F.logos && F.logos[k], 300); if (/^https:\/\//.test(v)) logos[k] = v; }
    const sg = F.suggest === undefined ? DEF.fortnite.suggest : (Array.isArray(F.suggest) ? F.suggest : []).slice(0, 20).map(x => ({ login: str(x && x.login, 25).toLowerCase().replace(/^@/, ''), label: str(x && x.label, 30), lang: x && x.lang === 'EN' ? 'EN' : 'FR' })).filter(x => /^[a-z0-9_]{3,25}$/.test(x.login)).map(x => ({ ...x, label: x.label || x.login }));
    const stc = F.structures === undefined ? DEF.fortnite.structures : (Array.isArray(F.structures) ? F.structures : []).slice(0, 30).map(x => ({ name: str(x && x.name, 40), logo: /^https:\/\//.test(str(x && x.logo, 300)) ? str(x.logo, 300) : '', channels: (Array.isArray(x && x.channels) ? x.channels : []).slice(0, 8).map(h => ({ login: str(h && h.login, 25).toLowerCase().replace(/^@/, ''), label: str(h && h.label, 30), lang: h && h.lang === 'EN' ? 'EN' : 'FR' })).filter(h => /^[a-z0-9_]{3,25}$/.test(h.login)).map(h => ({ ...h, label: h.label || h.login })) })).filter(x => x.name);
    c.fortnite = { logos, suggest: sg, structures: stc, patterns: pat, regions: (Array.isArray(F.regions) ? F.regions : []).map(x => str(x, 8).toUpperCase()).filter(x => /^[A-Z]{2,6}$/.test(x)).slice(0, 10), events: ev, stats: F.stats !== false };
  }
  if (Array.isArray(o.teams)) {
    const t = o.teams.map(x => ({ code: str(x && x.code, 8), name: str(x && x.name, 40), games: Array.isArray(x && x.games) ? x.games.filter(g => g === 'val' || g === 'lol') : [] })).filter(x => x.name).slice(0, 60);
    if (t.length) c.teams = t;
  }
  return c;
}
// chaînes surveillées (Valorant + LoL) ; une liste personnalisée sans aucune chaîne LoL reçoit celles par défaut
const channelsAll = S => { let c = S && S.channels; if (!c) return CHANNELS; if (!c.some(x => x.game === 'lol')) c = c.concat(CHANNELS.LOL); if (!c.some(x => x.game === 'fn')) c = c.concat(CHANNELS.FN); return c; };
const channelsOf = S => channelsAll(S).filter(c => !c.off);   // sans les chaînes désactivées
const teamChannelsOf = S => (S && S.teamChannels) || DEF.teamChannels;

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
  const current = load();
  const settings = clean({ ...current, ...patch, feat: { ...current.feat, ...patch.feat }, fortnite: { ...current.fortnite, ...patch.fortnite } });
  await store.setKey(KEY, JSON.stringify(settings));
  return load();
}

module.exports = { load, save, channelsOf, channelsAll, teamChannelsOf };
