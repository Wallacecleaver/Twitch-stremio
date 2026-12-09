'use strict';
// Fortnite : Majors (FNCS), championnat du monde (Global Championship) et Esports World Cup.
// Un tournoi Fortnite n'a pas de « A contre B » : chaque session (jour, finale…) devient un match « solo » dans le catalogue.
//   Sources : (1) l'API publique Osirion (fnapi.osirion.gg, sans clé en bêta ; une clé facultative peut être mise dans le dashboard) qui liste les tournois avec leurs horaires ;
//             (2) les événements ajoutés à la main dans le dashboard (pour les dates à venir).
const store = require('../lib/store');
const seal = require('../lib/seal');
const { yearOf, parisToMs, slug } = require('./model');

const OSI = process.env.OSIRION_API || 'https://fnapi.osirion.gg';
const COMPS = ['fnmajor', 'fnworld', 'fnewc'];
const DEF_PATTERNS = { fnmajor: 'major|fncs.?solo', fnworld: 'global.?champ|worlds', fnewc: 'ewc|esports.?world.?cup|world.?cup' };
const REGION_RE = /^(EU|NAE|NAW|NAC|NA|ASIA|BR|ME|OCE|ONSITE|GLOBAL|ALL)$/i;
const DEF_REGIONS = ['EU', 'ONSITE'];

// ---------- clé Osirion (gardée côté serveur, jamais renvoyée au navigateur) ----------
const KEY = 'esport:osirion';
async function getKey() {
  const stored = await store.getKey(KEY);
  return (stored ? seal.open(stored) : process.env.OSIRION_API_KEY || '')?.trim() || '';
}
async function keyInfo() { return { set: !!(await getKey()), inherited: !store.peek(KEY) && !!process.env.OSIRION_API_KEY }; }
async function setKey(k) {
  const key = String(k || '').trim();
  if (key.length > 512 || /[\r\n]/.test(key)) throw new Error('Clé Osirion invalide.');
  if (key && !seal.available()) throw new Error('Clé de chiffrement du serveur indisponible.');
  if (key) await store.setKey(KEY, seal.seal(key));
  else await store.delKey(KEY);
  memo.clear();
  stats.clear();
}

async function osi(path, key) {
  const r = await fetch(OSI + path, { headers: { ...(key ? { api_key: key } : {}), 'User-Agent': 'Esportio/1.2' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('Osirion : HTTP ' + r.status);
  const j = await r.json();
  if (!j || typeof j !== 'object' || j.success === false) throw new Error('Osirion : réponse inattendue');
  return j;
}

// ---------- noms lisibles ----------
const pretty = s => String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/\s+/g, ' ').trim();
function names(eventId, windowId) {
  const tok = s => String(s || '').replace(/^epicgames_/i, '').split(/[_-]+/).filter(Boolean);
  const et = tok(eventId), wt = tok(windowId);
  const region = (et.concat(wt).find(t => REGION_RE.test(t)) || '').toUpperCase();
  const keep = t => !/^S\d+$/i.test(t) && !REGION_RE.test(t);
  const evName = pretty(et.filter(keep).join(' ')) || pretty(eventId);
  // la session = ce que la fenêtre ajoute à l'événement (Day 1, Finals…)
  const extra = wt.filter(t => keep(t) && !et.map(x => x.toLowerCase()).includes(t.toLowerCase()));
  let session = pretty(extra.join(' '));
  if (!session) session = pretty(wt.filter(keep).join(' ')) || evName;
  return { evName, session, region };
}

const stateOf = (start, end, now = Date.now()) => (now < start ? 'upcoming' : now <= end + 20 * 60e3 ? 'live' : 'done');
const safe = s => String(s).replace(/[^\w-]/g, '_').slice(0, 80);

function mk({ raw, comp, evKey, evName, logo, stage, name, start, end, channels }) {
  const year = yearOf(start);
  return {
    id: 'fn~' + raw, raw, game: 'fn', solo: true, year, comp, channels: channels || null,
    league: { slug: comp, name: evName, image: logo || null },
    event: { key: evKey, name: evName + (new RegExp(String(year)).test(evName) ? '' : ' ' + year), logo: logo || null },
    stage: stage || '', startTime: start, endTime: end, state: stateOf(start, end), bestOf: null,
    teams: [{ name, code: '', logo: logo || null, score: null, win: null }],
  };
}

// ---------- tournois Osirion (API publique bêta fnapi.osirion.gg, sans clé) ----------
const memo = new Map();
const API_REGIONS = ['EU', 'ONSITE'];   // EU = tournois européens, ONSITE = finales sur place (Global Championship, EWC…)

function readRegion(region, key, force) {
  const cached = memo.get(region) || {};
  memo.set(region, cached);
  if (cached.pending) return cached.pending;
  if (!force && cached.expires > Date.now()) return cached.result;
  cached.pending = osi('/v1/tournaments?' + new URLSearchParams({ region, includeHistoricData: 'true' }), key).then(data => {
    if (!Array.isArray(data.tournaments)) throw new Error('Osirion : calendrier invalide');
    cached.last = { tournaments: data.tournaments, at: Date.now() };
    return { tournaments: data.tournaments };
  }).catch(error => {
    const last = cached.last && cached.last.at > Date.now() - 24 * 3600e3 ? cached.last : null;
    return {
      tournaments: last?.tournaments || [],
      stale: !!last,
      error: 'Osirion · ' + region + ' · ' + (error.message.startsWith('Osirion : ') ? error.message.slice(10) : 'source indisponible'),
    };
  }).then(result => {
    cached.result = result;
    cached.expires = Date.now() + (result.error ? 60e3 : 15 * 60e3);
    return result;
  }).finally(() => { delete cached.pending; });
  return cached.pending;
}

async function osirionWindows(force) {
  const key = await getKey();
  const results = await Promise.all(API_REGIONS.map(region => readRegion(region, key, force)));
  return {
    tournaments: results.flatMap(r => r.tournaments),
    errors: results.flatMap(r => r.error ? [r.error] : []),
    stale: results.some(r => r.stale),
  };
}

const ms = t => { const n = Date.parse(t); return Number.isFinite(n) ? n : null; };
const httpsImg = u => (/^https:\/\//.test(String(u || '')) ? String(u) : null);

// Tous les matchs (sessions) Fortnite voulus. `F` = réglages du dashboard.
async function matches({ comps, startYear = 2026, F = {}, force = false } = {}) {
  const patterns = ['fnewc', 'fnworld', 'fnmajor'].map(id => [id, new RegExp(F.patterns?.[id] || DEF_PATTERNS[id], 'i')]);
  const regions = F.regions?.length ? F.regions : DEF_REGIONS;
  const want = c => !comps || comps.includes(c), out = [];
  const { tournaments, errors, stale } = await osirionWindows(force);
  for (const t of tournaments) {
    if (!t?.eventId || !Array.isArray(t.eventWindows)) continue;
    const dd = t.displayData || {}, title = String(dd.longFormatTitle || [dd.titleLine1, dd.titleLine2].filter(Boolean).join(' ') || '').trim();
    const sourceName = [t.eventId, t.eventGroup, title].join(' ');
    const comp = patterns.find(([, pattern]) => pattern.test(sourceName))?.[0];
    if (!comp || !want(comp)) continue;
    const regs = (Array.isArray(t.regions) ? t.regions : []).map(x => String(x).toUpperCase());
    if (regs.length && !regs.some(x => regions.includes(x)) && !regions.includes('ALL')) continue;
    const evName = title || names(t.eventId, '').evName, logo = F.logos?.[comp] || httpsImg(dd.squarePosterImage);
    const evKey = 'fn-' + slug(String(t.eventId).replace(/^epicgames_/i, ''));
    for (const w of t.eventWindows) {
      const start = ms(w?.beginTime), finish = ms(w?.endTime);
      if (start === null || yearOf(start) < startYear || !w.eventWindowId) continue;
      const end = finish > start ? finish : start + 3 * 3600e3;
      const n = names(t.eventId, w.eventWindowId), rn = dd.roundNames?.[w.round];
      const scores = (Array.isArray(w.scoreLocations) ? w.scoreLocations : []).filter(Boolean);
      const sl = scores.find(x => x.isMain) || scores[0];
      const m = mk({
        raw: 'fn-' + safe(w.eventWindowId), comp, evKey, evName, logo, stage: regs.length === 1 ? regs[0] : '',
        name: n.session !== n.evName ? n.session : (rn || n.session), start, end,
      });
      if (sl) m.lb = { e: sl.leaderboardEventId, w: sl.leaderboardEventWindowId };
      out.push(m);
    }
  }
  // événements ajoutés à la main
  for (const ev of F.events || []) {
    if (!want(ev.comp)) continue;
    const evKey = 'fn-m-' + slug(ev.id || ev.name);
    (ev.sessions || []).forEach((s, i) => {
      const start = parisToMs(s.start), finish = parisToMs(s.end);
      if (start === null || yearOf(start) < startYear) return;
      const end = finish > start ? finish : start + 3 * 3600e3;
      out.push(mk({ raw: 'fn-m-' + safe((ev.id || slug(ev.name)) + '-' + (s.id || i)), comp: ev.comp, evKey, evName: ev.name, logo: ev.logo || (F.logos || {})[ev.comp], stage: s.stage || '', name: s.name || 'Session ' + (i + 1), start, end, channels: ev.channels }));
    });
  }
  const seen = new Set(), uniq = out.filter(m => !seen.has(m.raw) && seen.add(m.raw));
  return { matches: uniq.sort((a, b) => a.startTime - b.startTime), errors, stale };
}

// ---------- classement d'une session terminée : le haut du tableau ----------
const stats = new Map();
async function topPlayers(lb) {
  if (!lb || !lb.e || !lb.w) return null;
  const id = lb.e + '|' + lb.w, c = stats.get(id); if (c && c.exp > Date.now()) return c.v;
  let v = null;
  try {
    const j = await osi('/v1/tournaments/leaderboard?' + new URLSearchParams({ leaderboardEventId: lb.e, leaderboardEventWindowId: lb.w, page: '0' }), await getKey());
    v = ((j.leaderboard || {}).entries || []).slice(0, 5).map(e => ({ name: (e.players || []).map(p => p.username).filter(Boolean).join(' & ') || 'Équipe ' + e.rank, rank: e.rank, score: Math.round(Number(e.score) || 0) })).filter(p => p.name);
  } catch { v = null; }
  stats.set(id, { v, exp: Date.now() + (v ? 24 * 3600e3 : 10 * 60e3) }); if (stats.size > 100) stats.delete(stats.keys().next().value);
  return v;
}

// Test depuis le dashboard : l'API répond-elle, et quels tournois voit-on ?
async function test() {
  const { tournaments, errors, stale } = await osirionWindows(true);
  const n = new Set(tournaments.map(t => t?.eventId).filter(Boolean)).size;
  if (!n && errors.length === API_REGIONS.length) return { ok: false, error: errors.join(' · ') };
  return { ok: true, n, errors, stale };
}

module.exports = { COMPS, matches, stateOf, topPlayers, keyInfo, setKey, test };
