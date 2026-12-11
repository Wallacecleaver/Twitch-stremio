'use strict';
// Recherche publique des directs et des rediffusions de chaque chaîne.
const GQL = process.env.TW_GQL || 'https://gql.twitch.tv/gql';
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // identifiant public du lecteur web de Twitch
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const LOGIN_RE = /^[a-z0-9_]{3,25}$/;

async function gql(query, signal = AbortSignal.timeout(8000)) {
  const headers = { 'Client-ID': CLIENT_ID, 'Content-Type': 'application/json', 'User-Agent': UA };
  const r = await fetch(GQL, { method: 'POST', headers, body: JSON.stringify({ query }), signal });
  if (!r.ok) throw new Error('Twitch : HTTP ' + r.status);
  const j = await r.json().catch(() => ({}));
  if (!j.data) throw new Error('Twitch : réponse vide' + (j.errors && j.errors[0] ? ' (' + String(j.errors[0].message).slice(0, 80) + ')' : ''));
  return j.data;
}

// ----- qui est en direct ? (une seule requête pour toutes les chaînes) -----
const liveCache = new Map();
async function liveStatus(logins, signal) {
  const list = [...new Set(logins.filter(l => LOGIN_RE.test(l)))].sort(), k = list.join(',');
  if (!list.length) return {};
  const cached = liveCache.get(k);
  if (cached?.exp > Date.now()) return cached.promise;
  const q = 'query { ' + list.map((l, i) => 'c' + i + ': user(login: ' + JSON.stringify(l) + ') { login displayName profileImageURL(width: 150) stream { title viewersCount game { displayName } } }').join(' ') + ' }';
  const entry = {
    exp: Date.now() + 30000,
    promise: gql(q, signal).then(d => Object.fromEntries(list.flatMap((l, i) => {
      const { displayName, stream } = d['c' + i] || {};
      if (!stream) return [];
      return [[l, { login: l, name: displayName || l, live: true, viewers: Number(stream.viewersCount) || 0, title: stream.title || '', game: stream.game?.displayName || '' }]];
    }))),
  };
  if (liveCache.size >= 24) liveCache.delete(liveCache.keys().next().value);
  liveCache.set(k, entry);
  entry.promise.catch(() => { if (liveCache.get(k) === entry) liveCache.delete(k); });
  return entry.promise;
}

// ----- photos de profil des chaînes (page /Esport) -----
const avatarCache = new Map();
async function avatars(logins, signal = AbortSignal.timeout(4000)) {
  const list = [...new Set(logins.filter(l => LOGIN_RE.test(l)))];
  const missing = list.filter(l => !(avatarCache.get(l)?.exp > Date.now())).slice(0, 60);
  if (missing.length) {
    const d = await gql('query { ' + missing.map((l, i) => 'a' + i + ': user(login: ' + JSON.stringify(l) + ') { profileImageURL(width: 70) }').join(' ') + ' }', signal);
    missing.forEach((l, i) => avatarCache.set(l, { url: String(d['a' + i]?.profileImageURL || ''), exp: Date.now() + 6 * 3600e3 }));
    while (avatarCache.size > 500) avatarCache.delete(avatarCache.keys().next().value);
  }
  return Object.fromEntries(list.map(l => [l, avatarCache.get(l)?.url || '']).filter(([, url]) => url.startsWith('https://')));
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
    if (a.len <= 0 || !/^\d{1,20}$/.test(a.id) || end <= from || a.start >= to) continue;
    out.push({ v: a.id, s: Math.max(0, Math.floor((from - a.start) / 1000)), e: Math.min(a.len, Math.ceil((to - a.start) / 1000)) });
  }
  return out;
}

module.exports = { LOGIN_RE, gql, liveStatus, avatars, archives, partsForWindow };
