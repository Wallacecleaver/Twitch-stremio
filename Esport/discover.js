'use strict';
// Découverte automatique via les annuaires Twitch et Liquipedia.
const tw = require('./twitch');

const UA = 'Esportio/1.0 (https://github.com/Wallacecleaver/esport-stremio; addon Stremio personnel)';

// ---------- 1. annuaire Twitch (jeu VALORANT) ----------
const dirCache = new Map();
const DIRNAME = { val: 'VALORANT', lol: 'League of Legends', fn: 'Fortnite', rl: 'Rocket League' }, WIKI = { val: 'valorant', lol: 'leagueoflegends', fn: 'fortnite', rl: 'rocketleague' }, GAMERE = { val: /valorant/i, lol: /league of legends/i, fn: /fortnite/i, rl: /^rocket league$/i };
async function page(lang, after, game, signal) {
  const opts = '{ sort: VIEWER_COUNT' + (lang ? ', broadcasterLanguages: ["' + lang + '"]' : '') + ' }';
  const q = 'query { game(name: ' + JSON.stringify(DIRNAME[game] || DIRNAME.val) + ') { streams(first: 100' + (after ? ', after: ' + JSON.stringify(after) : '') + ', options: ' + opts + ') { edges { cursor node { title viewersCount broadcaster { login displayName broadcastSettings { language } } } } } } }';
  const d = await tw.gql(q, signal);
  return (((d.game || {}).streams || {}).edges || []);
}
async function directory(lang, pages, game, signal) {
  const k = game + '|' + lang + '|' + pages, c = dirCache.get(k);
  if (c && c.exp > Date.now()) return c.v;
  const out = []; let after = '', partial = false;
  for (let i = 0; i < pages; i++) {
    let e;
    try { e = await page(lang, after, game, signal); } catch { partial = true; break; }
    for (const x of e) {
      const n = x.node, b = n && n.broadcaster; if (!b || !b.login) continue;
      out.push({ login: String(b.login).toLowerCase(), name: b.displayName || b.login, title: n.title || '', viewers: Number(n.viewersCount) || 0, lang: String((b.broadcastSettings || {}).language || lang || '').toUpperCase() });
    }
    const cursor = e.at(-1)?.cursor;
    if (e.length < 100 || !cursor || cursor === after) break;
    after = cursor;
  }
  dirCache.set(k, { v: out, exp: Date.now() + (partial ? 15000 : 45000) });
  if (dirCache.size > 10) dirCache.delete(dirCache.keys().next().value);
  return out;
}

// ---------- 2. Liquipedia ----------
const lqCache = new Map();
async function lq(params, game, signal) {
  const u = 'https://liquipedia.net/' + (WIKI[game] || 'valorant') + '/api.php?' + new URLSearchParams({ format: 'json', origin: '*', ...params });
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' }, signal });
  if (!r.ok) throw new Error('Liquipedia HTTP ' + r.status);
  return r.json();
}
// chaînes Twitch citées sur la page de la compétition : [{ login }]
async function liquipediaChannels(eventName, year, game, signal) {
  const k = game + '|' + eventName + '|' + year, c = lqCache.get(k);
  if (c && c.exp > Date.now()) return c.v;
  let v = [], failed = false;
  try {
    const s = await lq({ action: 'query', list: 'search', srsearch: eventName.replace(/\b20\d\d\b/, '') + ' ' + year, srlimit: '6', srnamespace: '0' }, game, signal);
    const titles = ((s.query || {}).search || []).map(x => x.title);
    const preferred = { fn: /^(FNCS|Fortnite|Esports World Cup)/i, lol: /^(LEC|LFL|Worlds|World Championship|MSI|Mid-Season|League of Legends)/i, rl: /^(RLCS|Rocket League|Esports World Cup)/i, val: /^(VCT|Esports World Cup|Valorant)/i };
    const best = titles.find(t => t.includes(String(year)) && preferred[game].test(t)) || titles.find(t => t.includes(String(year))) || titles[0];
    if (best) {
      const p = await lq({ action: 'parse', page: best, prop: 'text', disablelimitreport: '1' }, game, signal);
      const html = String(((p.parse || {}).text || {})['*'] || '');
      const set = new Set();
      for (const m of html.matchAll(/Special:Stream\/twitch\/([A-Za-z0-9_]{3,25})/g)) set.add(m[1].toLowerCase());
      v = [...set].slice(0, 30).map(login => ({ login, page: best }));
    }
  } catch { failed = true; }
  lqCache.set(k, { v, exp: Date.now() + (failed ? 30000 : v.length ? 6 * 3600e3 : 600e3) });
  if (lqCache.size > 40) lqCache.delete(lqCache.keys().next().value);
  return v;
}

// Résultat : [{ login, name, title, viewers, lang, game, found: 'titre' | 'liquipedia' }], hors chaînes déjà connues (`known`).
async function discover(m, about, known) {
  const out = new Map(), skip = new Set(known), game = m.game || 'val';
  const signal = AbortSignal.timeout(4500);
  const fromWiki = async () => {
    const channels = await liquipediaChannels(m.event.name, m.year, game, signal);
    const statuses = await tw.liveStatus(channels.map(c => c.login).filter(login => !skip.has(login)), signal);
    return Object.values(statuses).filter(s => GAMERE[game].test(s.game)).map(s => ({ ...s, found: 'liquipedia' }));
  };
  const lists = await Promise.allSettled([
    directory('', 3, game, signal).then(list => list.map(s => ({ ...s, found: 'titre', game: DIRNAME[game] }))),
    directory('FR', 2, game, signal).then(list => list.map(s => ({ ...s, found: 'titre', game: DIRNAME[game] }))),
    fromWiki(),
  ]);
  for (const res of lists) if (res.status === 'fulfilled') for (const s of res.value) {
    if (!skip.has(s.login) && !out.has(s.login) && about(s.title)) out.set(s.login, s);
  }
  return [...out.values()];
}

module.exports = { discover };
