'use strict';
// Recherche publique des directs et des rediffusions de chaque chaîne.
const GQL = process.env.TW_GQL || 'https://gql.twitch.tv/gql';
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // identifiant public du lecteur web de Twitch
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const LOGIN_RE = /^[a-z0-9_]{3,25}$/;

async function gql(query) {
  const headers = { 'Client-ID': CLIENT_ID, 'Content-Type': 'application/json', 'User-Agent': UA };
  const r = await fetch(GQL, { method: 'POST', headers, body: JSON.stringify({ query }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Twitch : HTTP ' + r.status);
  const j = await r.json().catch(() => ({}));
  if (!j.data) throw new Error('Twitch : réponse vide' + (j.errors && j.errors[0] ? ' (' + String(j.errors[0].message).slice(0, 80) + ')' : ''));
  return j.data;
}

// ----- qui est en direct ? (une seule requête pour toutes les chaînes) -----
const liveCache = { v: null, k: '', exp: 0 };
async function liveStatus(logins) {
  const list = [...new Set(logins.filter(l => LOGIN_RE.test(l)))], k = list.join(',');
  if (liveCache.v && liveCache.k === k && liveCache.exp > Date.now()) return liveCache.v;
  if (!list.length) return {};
  const q = 'query { ' + list.map((l, i) => 'c' + i + ': user(login: ' + JSON.stringify(l) + ') { login displayName profileImageURL(width: 150) stream { title viewersCount game { displayName } } }').join(' ') + ' }';
  const d = await gql(q), out = {};
  list.forEach((l, i) => { const u = d['c' + i]; if (u) out[l] = { login: u.login || l, name: u.displayName || l, avatar: u.profileImageURL || '', live: !!u.stream, viewers: u.stream ? Number(u.stream.viewersCount) || 0 : 0, title: u.stream ? u.stream.title || '' : '', game: u.stream && u.stream.game ? u.stream.game.displayName : '' }; });
  liveCache.v = out; liveCache.k = k; liveCache.exp = Date.now() + 30000;
  return out;
}

// ----- archives (rediffusions) d'une chaîne -----
const arcCache = new Map();
async function archives(login, n = 40) {
  const c = arcCache.get(login);
  if (c && c.exp > Date.now()) return c.v;
  const d = await gql('query { user(login: ' + JSON.stringify(login) + ') { videos(first: ' + n + ', type: ARCHIVE, sort: TIME) { edges { node { id title publishedAt lengthSeconds } } } } }');
  const v = (((d.user || {}).videos || {}).edges || []).map(e => e.node).filter(Boolean).map(x => ({ id: String(x.id), title: x.title || '', start: Date.parse(x.publishedAt), len: Number(x.lengthSeconds) || 0 })).filter(x => x.start);
  arcCache.set(login, { v, exp: Date.now() + 600000 });
  if (arcCache.size > 60) arcCache.delete(arcCache.keys().next().value);
  return v;
}
// Archives d'une chaîne qui couvrent la fenêtre [from, to] (ms) : [{ v, s, e }] en secondes dans chaque vidéo.
function partsForWindow(arcs, from, to) {
  const out = [];
  for (const a of arcs.slice().sort((x, y) => x.start - y.start)) {
    const end = a.start + a.len * 1000;
    if (end < from || a.start > to) continue;
    out.push({ v: a.id, s: Math.max(0, Math.floor((from - a.start) / 1000)), e: Math.min(a.len, Math.ceil((to - a.start) / 1000)) });
  }
  return out;
}

module.exports = { LOGIN_RE, gql, liveStatus, archives, partsForWindow };
