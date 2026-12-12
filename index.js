'use strict';
/*
 * TwitchIO — version locale (hébergée sur ton PC, données dans data/data.json).
 *   /manifest.json            manifeste de l'addon
 *   /catalog/tv/<id>.json     « Lives populaires » (nécessite TWITCH_CLIENT_ID et TWITCH_CLIENT_SECRET)
 *   /meta/tv/twitch:<nom>.json  fiche d'une chaîne
 *   /stream/tv/twitch:<nom>.json  lien de lecture du live
 *   /test/<nom>               diagnostic : ce serveur obtient-il bien le flux de cette chaîne ?
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, pipeline } = require('stream');
const zlib = require('zlib');

// Configuration : fichier .env à côté de index.js. Il est créé au premier lancement (mot de passe du dashboard et clé de chiffrement générés).
(function loadEnv() {
  // Docker/VPS : une variable déclarée mais vide (ex. ADMIN_PASSWORD=) compte comme absente, pour que le mot de passe soit généré.
  for (const k of ['ADMIN_PASSWORD', 'SECRET', 'DATA_DIR', 'PORT', 'HOST', 'PUBLIC_URL']) if (process.env[k] === '') delete process.env[k];
  // ENV_FILE : emplacement du .env (dans Docker, il est mis dans le volume des données pour que le mot de passe généré survive aux mises à jour)
  const file = process.env.ENV_FILE ? path.resolve(process.env.ENV_FILE) : path.join(__dirname, '.env');
  if (!fs.existsSync(file)) {
    const pw = crypto.randomBytes(12).toString('base64url'), secret = crypto.randomBytes(32).toString('base64url');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, [
        '# Configuration de l\'addon (relis ce fichier en redémarrant l\'addon)',
        '# Tout le reste (Cloudflare, API Twitch, relais, adresse publique, port…) se règle dans le dashboard : /admin → Paramètres → Configuration.',
        '',
        '# Mot de passe du dashboard /admin',
        'ADMIN_PASSWORD=' + pw,
        '',
        '# Clé de chiffrement des jetons Twitch placés dans les liens d\'installation, et des jetons saisis dans le dashboard.',
        '# Changer cette valeur invalide tous les liens avec un compte lié (et il faut ressaisir les jetons du dashboard).',
        'SECRET=' + secret,
        '',
        '# Dossier du fichier data.json (stats, journal, profils, réglages) : doit rester ici, il est lu avant le dashboard',
        '#DATA_DIR=./data',
        '',
      ].join('\n'));
      console.log('Fichier .env créé. Mot de passe du dashboard (/admin) : ' + pw);
    } catch (e) { console.error('Impossible de créer le fichier .env :', e.message); }
  }
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of txt.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2]; if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined && v !== '') process.env[m[1]] = v.replace(/\\n/g, '\n');
  }
})();

const store = require('./lib/store');
const playbackLog = require('./lib/playback-log');
const conf = require('./lib/conf');
conf.init(); // réglages saisis dans le dashboard (Paramètres → Configuration) : appliqués avant tout le reste, ils remplacent les variables du .env
const makeAdmin = require('./lib/admin');
const makeKick = require('./lib/kick');
const createAdwatch = require('./lib/adwatch');
const liveAdState = require('./lib/live-ads');
const liveContinuity = require('./lib/live-continuity')();
const createDvr = require('./lib/live-dvr');
const createLiveAdReturn = require('./lib/live-ad-return');
const cfgLib = require('./lib/settings');
const esport = require('./Esport');
const esportWeb = require('./Esport/web');
const fmtLib = require('./lib/format');
const sealLib = require('./lib/seal');
const akeys = require('./lib/akeys');
const siteLib = require('./lib/site');
const jellyfin = require('./lib/jellyfin');
const { createJellyfinApi } = require('./lib/jellyfin-api');
const { createAlerts } = require('./lib/alerts');
const { readSession, sessionCookie } = require('./lib/alert-accounts');
const { LIVE_CATALOG, SCHEDULE_CATALOG, LIVE_PREFIX, SCHEDULE_PREFIX, scheduleId, isUpcoming, scheduleMeta } = require('./lib/alerts-stremio');

const PORT = process.env.PORT || 7000;
const HOST = process.env.HOST || '0.0.0.0';
const GQL = 'https://gql.twitch.tv/gql';
const ID_URL = process.env.TWITCH_ID_URL || 'https://id.twitch.tv'; // (surchargeable pour les tests)
const GQL_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // identifiant public du lecteur web de Twitch
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
let FEAT = siteLib.DEF.feat; // interrupteurs du dashboard (Paramètres), rafraîchis à chaque requête
const LOGIN_RE = /^[a-z0-9_]{3,25}$/;

const BLANK = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title></title></head><body style="margin:0;background:#0b0b10"></body></html>'; // accueil et chemins inconnus : rien à voir
// Content-Length toujours annoncé : sans lui Node répond en « chunked », et les lecteurs mpv/ffmpeg (Nuvio, Stremio PC) prennent la fin de la réponse pour une coupure et se reconnectent sans fin.
// Compression gzip (seulement si le client l'accepte) pour les pages, le JSON et les SVG : le dashboard fait 120 Ko, la page /config 70 Ko.
// Les listes de lecture (m3u8) ne sont JAMAIS compressées : mpv/ffmpeg s'y perdent. Les pages identiques sont compressées une seule fois (petit cache).
const ZIP_TYPE = /^(text\/html|application\/json|image\/svg\+xml|text\/css|application\/javascript)/, zipMemo = new Map();
const gzipBody = (type, body) => {
  if (typeof body !== 'string' || body.length < 1400) return null;
  const memo = type.startsWith('text/html');
  if (memo && zipMemo.has(body)) return zipMemo.get(body);
  const z = zlib.gzipSync(body, { level: memo ? 9 : 5 });
  if (memo) { if (zipMemo.size >= 8) zipMemo.delete(zipMemo.keys().next().value); zipMemo.set(body, z); }
  return z;
};
const send = (res, code, type, body, h = {}) => {
  const hd = { 'Content-Type': type, ...h };
  if (code === 200 && ZIP_TYPE.test(type) && !hd['Content-Encoding'] && /\bgzip\b/.test(String(res.req && res.req.headers['accept-encoding'] || ''))) {
    const z = gzipBody(type, body);
    if (z) { body = z; hd['Content-Encoding'] = 'gzip'; hd.Vary = 'Accept-Encoding'; }
  }
  if (code !== 204 && code !== 304 && !Object.keys(hd).some(k => k.toLowerCase() === 'content-length') && (typeof body === 'string' || Buffer.isBuffer(body))) hd['Content-Length'] = Buffer.byteLength(body);
  res.writeHead(code, hd); res.end(body);
};
const json = (res, o, h) => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(o), { 'Cache-Control': 'no-store', ...h });

/* ------------------------------------------------------------------ lecture d'un live (méthode non officielle) */
const TOKEN_QUERY = 'query PlaybackAccessToken($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename } videoPlaybackAccessToken(id: $vodID, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename } }';

const PERSISTED_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'; // requête enregistrée utilisée par le lecteur web
async function accessToken(login, playerType = 'site', clientId = GQL_CLIENT_ID, o = {}) {
  const headers = { 'Client-ID': clientId, 'Content-Type': 'application/json', 'User-Agent': o.ua || UA };
  if (o.oauth) { headers.Authorization = 'OAuth ' + o.oauth; headers['X-Device-Id'] = crypto.randomBytes(16).toString('hex'); }
  const body = o.persisted
    ? { operationName: 'PlaybackAccessToken', variables: { isLive: true, login, isVod: false, vodID: '', playerType, platform: o.platform || 'web' }, extensions: { persistedQuery: { version: 1, sha256Hash: PERSISTED_HASH } } }
    : { operationName: 'PlaybackAccessToken', variables: { isLive: true, login, isVod: false, vodID: '', playerType }, query: TOKEN_QUERY };
  const r = await fetch(GQL, { method: 'POST', headers, signal: AbortSignal.timeout(10000), body: JSON.stringify(body) });
  if (!r.ok) throw new Error('Twitch (GQL) : HTTP ' + r.status);
  const j = await r.json().catch(() => ({}));
  const t = j && j.data && j.data.streamPlaybackAccessToken;
  if (!t || !t.value || !t.signature) throw new Error('Twitch n\'a pas fourni de jeton de lecture' + (j && j.errors ? ' : ' + String(j.errors[0] && j.errors[0].message).slice(0, 100) : ''));
  return t;
}
// Variantes de demande à Twitch pour obtenir les qualités HEVC / AV1 (1440p et plus) : on les essaie toutes et on garde la meilleure.
const WEB = { platform: 'web', player_backend: 'mediaplayer', playlist_include_framerate: 'true', reassignments_supported: 'true', transcode_mode: 'cbr_v1' };
const ANDROID_UA = 'Dalvik/2.1.0 (Linux; U; Android 7.1.2; SM-G977N Build/LMY48Z) tv.twitch.android.app/16.8.1/1608010';
const TV_UA = 'Mozilla/5.0 (Linux; Android 7.1; Smart Box C1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36';
const TV_ID = 'ue6666qo983tsx6so1t0vnawi233wa', ANDROID_ID = 'kd1unb4b3q4t58fwlpcbzcbnm76a8fp'; // identifiants publics des applications Twitch TV et Android
// applications utilisables pour la connexion par code : le jeton n'est valable qu'avec l'identifiant qui l'a créé (préfixe « ac: » ou « tv: » dans le jeton chiffré)
const DC_CLIENTS = [{ k: 'ac', id: ANDROID_ID, ua: ANDROID_UA }, { k: 'tv', id: TV_ID, ua: TV_UA }];
// jeton lié : { raw, cid, ua } — les jetons « par code » (ac:/tv:) ne marchent qu'avec l'identifiant de leur application
const tokOf = oauth => { const m = /^(ac|tv):(.+)$/.exec(oauth || ''), c = m && DC_CLIENTS.find(x => x.k === m[1]); return c ? { raw: m[2], cid: c.id, ua: c.ua } : { raw: oauth, cid: GQL_CLIENT_ID, ua: UA }; };
// copie de la demande du lecteur web de Twitch (relevée dans Chrome) : adresse /api/v2/, include_unavailable, acmb, etc.
const hex = n => [...Array(n)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const WEBV2 = (codecs, unavailable = true) => login => ({
  acmb: Buffer.from(JSON.stringify({ AppVersion: '76ac281a-9974-467d-bf30-ba2ea81eec47', ClientApp: 'twilight', URL: 'https://www.twitch.tv/' + login })).toString('base64'),
  browser_family: 'chrome', browser_version: '155.0', cdm: 'wv', enable_score: 'true', ...(unavailable ? { include_unavailable: 'true' } : {}), lang: 'fr', os_name: 'Windows', os_version: 'NT 10.0',
  platform: 'web', play_session_id: hex(32), player_backend: 'mediaplayer', player_version: '1.57.0-rc.2', playlist_include_framerate: 'true', reassignments_supported: 'true', supported_codecs: codecs, transcode_mode: 'cbr_v1',
});
const EXACT = { _exact: 1, allow_source: 'true', allow_audio_only: 'true', include_unavailable: 'true', multigroup_video: 'false', platform: 'web', playlist_include_framerate: 'true', supported_codecs: 'av1,h265,h264' }; // demande de l'application Xtra
const AUTH_TRIES = [
  { auth: 1, tok: 'site', v2: true, q: WEBV2('av1,h265,h264') },
  { auth: 1, tok: 'site', v2: true, persisted: true, q: EXACT },
  { auth: 1, tok: 'site', v2: true, q: EXACT },
  { auth: 1, tok: 'site', v2: true, persisted: true, q: WEBV2('h265,h264') },
];
const HEVC_TRIES = [
  { tok: 'site', v2: true, q: WEBV2('av1,h265,h264') },
  { tok: 'site', v2: true, q: WEBV2('h265,h264') },
  { tok: 'site', v2: true, q: WEBV2('av1,h265,h264', false) },
  { tok: 'site', q: { supported_codecs: 'av1,h265,h264', ...WEB } },
  { tok: 'site', q: { supported_codecs: 'h265,h264', ...WEB } },
  { tok: 'site', q: { supported_codecs: 'av1,h264', ...WEB } },
  { tok: 'site', q: { supported_codecs: 'av1,h265,h264' } },
  { tok: 'site', q: { supported_codecs: 'av01,hev1,avc1' } },
  { tok: 'site', q: { supported_codecs: 'hev1,avc1' } },
  { tok: 'embed', q: { supported_codecs: 'av1,h265,h264', ...WEB } },
  { tok: 'popout', q: { supported_codecs: 'av1,h265,h264', ...WEB } },
  { tok: 'site', cid: TV_ID, q: { supported_codecs: 'av1,h265,h264', ...WEB } },
  { tok: 'site', cid: TV_ID, q: { supported_codecs: 'h265,h264' } },
  { tok: 'site', cid: ANDROID_ID, q: { supported_codecs: 'av1,h265,h264', ...WEB } },
  { tok: 'site', cid: ANDROID_ID, q: { supported_codecs: 'h265,h264' } },
];
function usherUrl(login, t, extra, v2, shortSegments = FEAT.fast) {
  const exact = extra && extra._exact; if (exact) { extra = { ...extra }; delete extra._exact; }
  const defaults = exact ? {} : { allow_source: 'true', allow_audio_only: 'true', player: 'twitchweb', type: 'any', supported_codecs: 'avc1' };
  const q = new URLSearchParams({ sig: t.signature, token: t.value, p: String(Math.floor(Math.random() * 1e7)), ...defaults, ...(shortSegments ? { fast_bread: 'true' } : {}), ...extra });
  return 'https://usher.ttvnw.net/api/' + (v2 ? 'v2/' : '') + 'channel/hls/' + login + '.m3u8?' + q;
}
// qualités individuelles d'une liste de lecture principale : [{ name, url }]
function variantsOf(txt) {
  const names = {}, variants = [], lines = String(txt).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-MEDIA')) {
      const g = (lines[i].match(/GROUP-ID="([^"]+)"/) || [])[1], n = (lines[i].match(/NAME="([^"]+)"/) || [])[1];
      if (g && n) names[g] = n;
    }
    if (lines[i].startsWith('#EXT-X-STREAM-INF') && /^https?:\/\//.test(lines[i + 1] || '')) {
      const L = lines[i], g = (L.match(/VIDEO="([^"]+)"/) || [])[1], res = L.match(/RESOLUTION=(\d+)x(\d+)/), fr = L.match(/FRAME-RATE=([\d.]+)/), bw = L.match(/(?:^|[:,])BANDWIDTH=(\d+)/);
      const h = res ? Number(res[2]) : 0, fps = fr ? Math.round(Number(fr[1])) : 0;
      let name = (g && names[g]) || '';
      const audio = /audio_only/i.test(g || '') || /audio/i.test(name) || (!res && /audio/i.test(L));
      if (audio) name = 'Audio seul';
      else if (!/\d{3,4}p/.test(name)) name = h ? h + 'p' + (fps > 30 ? fps : '') : (g && g !== 'chunked' ? g : bw ? (Number(bw[1]) / 1e6).toFixed(1) + ' Mb/s' : 'Source');
      variants.push({ name, url: lines[i + 1].trim(), h, fps, audio, bw: bw ? Number(bw[1]) : 0, codec: cfgLib.videoCodec(L) });
    }
  }
  return variants;
}
// Retourne { url, qualities } si la chaîne est en direct, sinon { offline: true }
const hevcCache = new Map();
// Préfère « popout » pour limiter les pubs au démarrage (Twitch Guard 1.16.4).
// EMBED_FIRST=0 reste le réglage pour utiliser directement le lecteur « site ».
async function liveOfficial(login, shortSegments) {
  const open = type => liveOnce(login, type, null, null, false, shortSegments);
  if (process.env.EMBED_FIRST === '0') return open('site');
  try { const r = await open('popout'); if (!r.offline && r.variants.length) return r; } catch { /* repli sur « site » */ }
  return open('site');
}
async function liveStream(login, hevc, oauth, profile, fast = cfgLib.fastLatency(profile, FEAT.fast)) {
  const shortSegments = cfgLib.fastLatency(profile, FEAT.fast);
  if (!hevc && !oauth) return liveOfficial(login, shortSegments);
  const account = oauth ? crypto.createHash('sha1').update(oauth).digest('hex').slice(0, 8) : '';
  const ck = [login, account, profile?.cap, profile?.fps60, shortSegments, fast].join('|'), c = hevcCache.get(ck);
  if (c && c.exp > Date.now()) return c.v;
  const dcm = /^(ac|tv):(.+)$/.exec(oauth || ''), raw = dcm ? dcm[2] : oauth; // connexion par code : le jeton n'est valable qu'avec l'identifiant de l'application qui l'a créé
  const dcc = dcm ? DC_CLIENTS.find(c => c.k === dcm[1]) : null;
  const DC_TRIES = dcc ? [
    { auth: 1, tok: 'site', cid: dcc.id, q: { supported_codecs: 'av1,h265,h264', ...WEB } },
    { auth: 1, tok: 'site', cid: dcc.id, q: { supported_codecs: 'h265,h264' } },
    { auth: 1, tok: 'site', cid: dcc.id, v2: true, q: WEBV2('av1,h265,h264') },
    { auth: 1, tok: 'site', cid: dcc.id, v2: true, persisted: true, q: EXACT },
  ] : [];
  const list = (oauth ? (dcm ? DC_TRIES : AUTH_TRIES) : []).concat(HEVC_TRIES), tokens = {};
  const attempts = list.map(async t => {
    const key = t.tok + (t.cid || '') + (t.auth ? 'A' : '') + (t.persisted ? 'P' : ''), tk = await (tokens[key] ||= accessToken(login, t.tok, t.cid, { oauth: t.auth ? raw : null, persisted: t.persisted, ua: t.auth && dcc ? dcc.ua : undefined }));
    const r = await liveOnce(login, t.tok, typeof t.q === 'function' ? t.q(login) : t.q, tk, t.v2, shortSegments);
    r.tk = tk;
    return r;
  });
  const heights = new Map();
  const hOf = r => {
    if (!heights.has(r)) {
      const variants = profile && r.text ? variantsOf(cfgLib.filterMaster(absolutize(r.text, r.url), profile, true)) : r.variants;
      heights.set(r, Math.max(0, ...variants.filter(v => !v.audio).map(v => v.h)));
    }
    return heights.get(r);
  };
  const all = Promise.allSettled(attempts);
  let res;
  if (fast) {
    // Une fois une qualité jouable disponible, laisse un court délai aux autres qualités.
    const observed = [];
    const playable = attempts.map((attempt, i) => attempt.then(value => {
      observed[i] = { status: 'fulfilled', value };
      if (value.offline || !hOf(value)) throw new Error('Aucune qualité jouable');
    }, reason => {
      observed[i] = { status: 'rejected', reason };
      throw reason;
    }));
    const usable = await Promise.any(playable).then(() => true, () => false);
    res = usable ? await shortPlaybackProbe(all, 1000) || Array.from(observed) : await all;
  } else res = await all;
  res = list.map((_, i) => res[i] || { status: 'pending' });
  function choose(results) {
    const ok = results.flatMap((result, i) => result.status === 'fulfilled' ? [{ i, r: result.value }] : []);
    if (!ok.length) throw results[0].reason;
    const live = ok.filter(attempt => !attempt.r.offline);
    live.sort((a, b) => hOf(b.r) - hOf(a.r) || a.i - b.i);
    const best = live.length ? { ...live[0].r, essai: live[0].i + 1 } : { ...ok[0].r };
    best.essais = results.map((x, i) => (list[i].auth ? 'compte:' : '') + (x.status === 'fulfilled' ? (x.value.offline ? 'hors ligne' : hOf(x.value) + 'p') : x.status === 'pending' ? 'en cours' : 'échec (' + String(x.reason && x.reason.message).slice(0, 40) + ')'));
    if (oauth) { // ce que Twitch accorde à ce compte
      const a = ok.find(o => list[o.i].auth && o.r.tk), j = (() => { try { return a ? JSON.parse(a.r.tk.value) : null; } catch { return null; } })();
      best.compte = j ? { resolution: j.maximum_resolution || '?', connecte: !!j.user_id } : { resolution: null, connecte: false };
    }
    delete best.tk;
    return best;
  }
  const best = choose(res);
  const pending = res.some(x => x.status === 'pending');
  const entry = { v: best, exp: Date.now() + (pending ? 4000 : 20000) };
  if (hevcCache.size > 100) hevcCache.clear();
  hevcCache.set(ck, entry);
  if (pending) all.then(results => {
    if (hevcCache.get(ck) === entry) hevcCache.set(ck, { v: choose(results), exp: Date.now() + 20000 });
  }).catch(() => {});
  return best;
}
async function liveOnce(login, tokType, extra, tok, v2, shortSegments) {
  const t = tok || await accessToken(login, tokType), url = usherUrl(login, t, extra, v2, shortSegments);
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
  if (r.status === 404) return { offline: true, status: 404 };
  if (!r.ok) throw new Error('Twitch (usher) : HTTP ' + r.status);
  const txt = await r.text();
  if (!txt.startsWith('#EXTM3U')) throw new Error('Réponse de Twitch inattendue (pas une liste de lecture)');
  const qualities = [...txt.matchAll(/NAME="([^"]+)"/g)].map(m => m[1]);
  const variants = variantsOf(txt);
  return { url, qualities, variants, text: txt, status: r.status };
}


/* ------------------------------------------------------------------ relais « sans pub » (variable PROXIES pour changer la liste) */
// Un relais renvoie la liste de lecture d'une chaîne depuis une autre région, où Twitch n'insère pas de publicité.
// Format de PROXIES : une adresse par ligne, avec {channel} (nom optionnel : « Nom | adresse »).
const Q = '?allow_source=true&allow_audio_only=true';
const DEFAULT_PROXIES = [
  ['Luminous EU', 'https://eu.luminous.dev/live/{channel}'], ['Luminous EU 2', 'https://eu2.luminous.dev/live/{channel}'], ['Luminous EU 3', 'https://eu3.luminous.dev/live/{channel}'],
  ['Luminous AS', 'https://as.luminous.dev/live/{channel}'], ['Nadeko', 'https://twitch-al.nadeko.net/live/{channel}'],
  ['Perfprod EU', 'https://lb-eu.cdn-perfprod.com/live/{channel}'], ['Perfprod EU 2', 'https://lb-eu2.cdn-perfprod.com/live/{channel}'], ['Perfprod EU 3', 'https://lb-eu3.cdn-perfprod.com/live/{channel}'],
  ['Perfprod EU 4', 'https://lb-eu4.cdn-perfprod.com/live/{channel}'], ['Perfprod EU 5', 'https://lb-eu5.cdn-perfprod.com/live/{channel}'], ['Perfprod NA', 'https://lb-na.cdn-perfprod.com/live/{channel}'],
  ['Perfprod AS', 'https://lb-as.cdn-perfprod.com/live/{channel}'], ['Perfprod SA', 'https://lb-sa.cdn-perfprod.com/live/{channel}'],
].map(([name, url]) => ({ name, url: url + Q }));
const allProxies = () => {
  const env = String(process.env.PROXIES || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (!env.length) return DEFAULT_PROXIES;
  return env.map((l, i) => { const [a, b] = l.includes('|') ? l.split('|').map(x => x.trim()) : ['Relais ' + (i + 1), l]; return { name: a, url: b }; }).filter(x => /^https:\/\/.+\{channel\}/.test(x.url));
};
const proxyList = () => allProxies().filter(x => !FEAT.offRelays.includes(x.name));
// Chaînes protégées (2K, flux réservés) : un relais qui répond 403 pour une chaîne est mis de côté 10 min pour CETTE chaîne seulement (idée du script Twitch HLS Proxy 1.11).
// On passe donc tout de suite au flux de secours, sans redemander le relais, et ce 403 n'est pas compté comme une panne du relais.
const ban403 = new Map();
const BAN403_MS = 10 * 60 * 1000;
const isBanned = (login, name) => (ban403.get(login + '|' + name) || 0) > Date.now();
const isMaster = t => typeof t === 'string' && t.startsWith('#EXTM3U') && /#EXT-X-STREAM-INF/.test(t);
async function askProxy(px, login, signal, hevc, cfg) {
  const t0 = Date.now();
  const url = new URL(px.url.replace('{channel}', login));
  if (cfgLib.fastLatency(cfg, FEAT.fast)) url.searchParams.set('fast_bread', 'true');
  else if (cfg?.latency === 'stable') url.searchParams.delete('fast_bread');
  if (hevc) url.searchParams.set('supported_codecs', 'av1,h265,h264');
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), FEAT.timeout);
  const abort = () => ctl.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctl.signal, redirect: 'follow' });
    const text = await r.text();
    if (r.status === 403) { if (ban403.size > 500) ban403.clear(); ban403.set(login + '|' + px.name, Date.now() + BAN403_MS); throw Object.assign(new Error('HTTP 403 (chaîne protégée)'), { is403: true }); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (!isMaster(text)) throw new Error('réponse inattendue');
    store.incr('r|' + px.name + '|ok'); store.incr('r|' + px.name + '|ms', Date.now() - t0);
    return { name: px.name, url: r.url || url.href, text, ms: Date.now() - t0 };
  } catch (e) { if (!(signal && signal.aborted) && !e.is403) store.incr('r|' + px.name + '|fail'); throw Object.assign(new Error(e.name === 'AbortError' ? 'délai dépassé' : e.message), { ms: Date.now() - t0, proxy: px.name }); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
async function relayReport(login) {
  if (!LOGIN_RE.test(login)) return { erreur: 'nom de chaîne invalide' };
  const inspect = async r => { // où sont les segments, et y a-t-il des pubs dans la liste de lecture ?
    const v = variantsOf(absolutize(r.text, r.url)).filter(x => !x.audio).pop();
    if (!v) return {};
    try {
  const pr = await fetch(v.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(3000) }), t = await pr.text();
  const seg = t.split(/\r?\n/).find(l => /^https?:\/\//.test(l));
  return { qualite_testee: v.name, liste_http: pr.status, hote_liste: new URL(v.url).hostname, hote_segments: seg ? new URL(seg).hostname : null, pubs_detectees: liveAdState(t) !== 'clean' };
    } catch (e) { return { qualite_testee: v.name, liste_erreur: e.message }; }
  };
  const rows = await Promise.all(proxyList().map(px => askProxy(px, login).then(async r => ({ relais: px.name, ok: true, ms: r.ms, ...(await inspect(r)) }), e => ({ relais: px.name, ok: false, ms: e.ms, erreur: e.message }))));
  const direct = await liveStream(login).then(async d => d.offline ? { hors_ligne: true } : { officiel: await inspect({ text: await fetch(d.url, { headers: { 'User-Agent': UA } }).then(x => x.text()), url: d.url }) }, e => ({ officiel_erreur: e.message }));
  return { chaine: login, relais_valides: rows.filter(r => r.ok).length, sur: rows.length, flux_officiel: direct, detail: rows.filter(r => r.ok).concat(rows.filter(r => !r.ok).map(r => ({ relais: r.relais, ok: false, erreur: r.erreur }))) };
}
// Test à la demande des moyens anti-pub hors relais (dashboard › Anti-pub › Secours Twitch).
async function methodsReport(login) {
  if (!LOGIN_RE.test(login)) return { erreur: 'nom de chaîne invalide' };
  const auth = await ownerToken().catch(() => null), codecs = 'av1,h265,h264';
  const row = async (nom, load) => {
    const t0 = Date.now();
    try {
      const r = await load();
      if (r.offline) return { nom, ok: false, ms: Date.now() - t0, detail: 'chaîne hors ligne' };
      const best = variantsOf(absolutize(r.text, r.url)).filter(v => !v.audio).sort(byQuality)[0];
      if (!best) throw new Error('flux indisponible');
      const m = await fetch(best.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(4000) }), text = await m.text();
      if (!m.ok || !isPlayableMedia({ ok: true, text })) throw new Error('flux indisponible');
      return { nom, ok: true, ms: Date.now() - t0, hauteur: best.h, codec: best.codec, pubs: liveAdState(text) !== 'clean' };
    } catch (e) { return { nom, ok: false, ms: Date.now() - t0, detail: playbackLog.failure(e).result }; }
  };
  const replay = async () => {
    const t0 = Date.now(), nom = 'Rediffusion du live (Adblock VOD)';
    const cfg = cfgLib.forTier(cfgLib.playback(cfgLib.normalize({ hevc: true, modes: { high: 'vod' } }), FEAT), 'high');
    const { replay: r, replayNote } = await liveReplay(login, { ...cfg, vod: true }, auth);
    if (!r) return { nom, ok: false, ms: Date.now() - t0, detail: replayNote || 'indisponible' };
    const best = variantsOf(r.text).filter(v => !v.audio).sort(byQuality)[0];
    return { nom, ok: true, ms: Date.now() - t0, hauteur: best?.h, codec: best?.codec, pubs: false };
  };
  const rows = await Promise.all([
    row('Flux officiel sans compte', () => liveOnce(login, 'site', null)),
    auth ? row('Secours compte Twitch', () => accountBackup(login, auth)) : { nom: 'Secours compte Twitch', ok: false, detail: 'aucun compte lié dans Paramètres › Compte Twitch' },
    ...SHADOW_HD.map(c => row('Secours ' + c.label, async () => {
      const tk = await accessToken(login, c.type, c.cid || GQL_CLIENT_ID, { persisted: true, platform: c.platform, ua: c.ua });
      return liveOnce(login, c.type, { _exact: 1, allow_source: 'true', allow_audio_only: 'true', fast_bread: 'true', include_unavailable: 'true', multigroup_video: 'false', platform: c.platform, playlist_include_framerate: 'true', supported_codecs: codecs }, tk, true);
    })),
    replay(),
  ]);
  return { chaine: login, detail: rows };
}
// Secours façon Swap+ : si le flux principal est inutilisable ou annonce une pub, on essaie les autres lecteurs Twitch.
const isPlayableMedia = r => r.ok && r.text.startsWith('#EXTM3U') && r.text.includes('#EXTINF:');
function requireCleanMedia(r, allowUpcoming = false) {
  if (!isPlayableMedia(r)) throw new Error('flux indisponible');
  const ad = liveAdState(r.text);
  if (ad === 'active' || (!allowUpcoming && ad === 'upcoming')) throw Object.assign(new Error('pub détectée'), { ads: true });
}
async function cleanMaster(r, cfg, allowUpcoming = false) { // valide la liste de segments d'une qualité vidéo avant de retenir la source
  const master = cfgLib.filterMaster(absolutize(r.text, r.url), cfg, true);
  const v = variantsOf(master).filter(x => !x.audio).pop();
  if (!v) throw new Error('qualité absente');
  const media = await shortPlaybackProbe(fetchPlaylist(v.url), 3000);
  if (!media) throw new Error('flux indisponible');
  requireCleanMedia(media, allowUpcoming);
  return r;
}
const SHADOW_HD = [ // sources « ombre » 1080p (H.264) de Twitch Guard 1.15.2 : web et Android (identifiant d'application Android, comme XtraPlus)
  { label: 'frontpage', type: 'frontpage', platform: 'web' },
  { label: 'popout', type: 'popout', platform: 'web' },
  { label: 'android/frontpage', type: 'frontpage', platform: 'android', cid: ANDROID_ID, ua: ANDROID_UA },
  { label: 'android/popout', type: 'popout', platform: 'android', cid: ANDROID_ID, ua: ANDROID_UA },
  { label: 'embed', type: 'embed', platform: 'web' },
];
const backupGood = new Map(); // chaîne → { type, exp } : type de lecteur de secours qui a donné un flux sans pub
async function backupSource(login, select, signal, hevc, cfg) {
  const t0 = Date.now();
  const supported_codecs = hevc ? 'av1,h265,h264' : 'avc1';
  const inspect = async (label, type, r) => {
    signal.throwIfAborted();
    if (r.offline || !isMaster(r.text)) throw new Error('flux indisponible');
    const source = { name: 'Secours ' + label, url: r.url, text: r.text, ms: Date.now() - t0 };
    return { label, type, value: await select(source) };
  };
  // Sources 1080p60 sondées EN PARALLÈLE sur usher v2 (Twitch Guard 1.15.2 / 1.15.3 : ~0,5 s au lieu d'enchaîner les essais) ; la première sans pub gagne.
  const hdTry = async c => {
    const tk = await accessToken(login, c.type, c.cid || GQL_CLIENT_ID, { persisted: true, platform: c.platform, ua: c.ua });
    signal.throwIfAborted();
    const r = await liveOnce(login, c.type, { _exact: 1, allow_source: 'true', allow_audio_only: 'true', include_unavailable: 'true', multigroup_video: 'false', platform: c.platform, playlist_include_framerate: 'true', supported_codecs }, tk, true, cfgLib.fastLatency(cfg, true));
    return inspect(c.label, c.type, r);
  };
  let winner;
  try {
    winner = await Promise.any(SHADOW_HD.map(hdTry));
  } catch { // aucune source HD propre : on essaie les formats habituels dans le temps restant
    const cached = backupGood.get(login), good = cached && cached.exp > Date.now() ? cached.type : null;
    const types = ['autoplay', 'embed', 'popout', 'frontpage', 'thunderdome', 'picture-by-picture'].sort((a, b) => (b === good) - (a === good));
    for (const type of types) {
      if (signal.aborted) return null;
      try {
        const tk = await accessToken(login, type, GQL_CLIENT_ID, type === 'autoplay' ? { persisted: true, platform: 'android' } : ['frontpage', 'thunderdome', 'picture-by-picture'].includes(type) ? { persisted: true, platform: 'web' } : {});
        signal.throwIfAborted();
        const r = await liveOnce(login, type, { player_type: type, supported_codecs }, tk, false, cfgLib.fastLatency(cfg, FEAT.fast));
        winner = await inspect(type, type, r);
        break;
      } catch { /* type suivant */ }
    }
  }
  if (!winner || signal.aborted) return null;
  store.incr('backup|' + winner.label);
  backupGood.set(login, { type: winner.type, exp: Date.now() + 30 * 60000 });
  if (backupGood.size > 200) backupGood.clear();
  return winner.value;
}
const SWAP_WAIT_MS = 2500;
async function preferredBackup(login, select, hevc = false, cfg) {
  if (process.env.BACKUP_ADFREE === '0') return null;
  const ctl = new AbortController();
  let timer;
  try {
    return await Promise.race([
      backupSource(login, select, ctl.signal, hevc, cfg),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), SWAP_WAIT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}
async function firstProxy(login, hevc, select, cfg) {
  const all = new AbortController();
  try {
    const { source, value } = await Promise.any(proxyList().filter(px => !isBanned(login, px.name)).map(async px => {
      const source = await askProxy(px, login, all.signal, hevc, cfg);
      try { return { source, value: await select(source) }; }
      catch (e) { if (e.ads) store.incr('r|' + source.name + '|ads'); throw e; }
    }));
    store.incr('r|' + source.name + '|win');
    return value;
  } catch { return null; }
  finally { all.abort(); }
}
const proxyCache = new Map();
async function bestProxy(login, hevc, cfg) {
  const key = [login, !!hevc, cfg?.cap, cfg?.fps60, cfg?.latency, FEAT.fast].join('|'), cached = proxyCache.get(key);
  if (cached && cached.exp > Date.now()) return cached.p;
  const entry = { p: firstProxy(login, hevc, source => cleanMaster(source, cfg), cfg), exp: Infinity };
  if (proxyCache.size > 200) proxyCache.clear();
  proxyCache.set(key, entry);
  const winner = await entry.p;
  entry.exp = Date.now() + (winner ? 15000 : 5000);
  return winner;
}
async function liveAlternative(login, cfg, primary) {
  if (FEAT.relays === false || primary?.offline) return null;
  const select = source => cleanMaster(source, cfg);
  if (primary) {
    if (cfg.liveAdMode === 'swap' && variantsOf(cfgLib.filterMaster(primary.text, cfg, true)).some(v => !v.audio)) return null;
    if (await cleanMaster(primary, cfg, process.env.MIDAD_PRE !== '0').catch(() => null)) return null;
  }
  return await preferredBackup(login, select, cfg.hevc, cfg) || bestProxy(login, cfg.hevc, cfg);
}
async function selectLiveSource(login, cfg, auth, checked, fast) {
  if (cfg.liveAdMode === 'proxy') {
    const alternate = await bestProxy(login, false, cfg);
    if (alternate) return { primary: null, alternate };
  }
  let primary = checked, error;
  if (!primary) {
    try {
      primary = cfg.adMode === 'direct' && !cfg.hevc ? await liveOnce(login, 'site', null, null, false, cfgLib.fastLatency(cfg, FEAT.fast)) : await liveStream(login, cfg.hevc, cfg.hevc ? auth : null, cfg, fast);
    } catch (e) { error = e; }
  }
  const alternate = cfg.relay && cfg.liveAdMode !== 'proxy' ? await liveAlternative(login, cfg, primary) : null;
  if (!primary && !alternate) throw error;
  return { primary, alternate };
}
// adresses relatives de la liste de lecture -> absolues (le lecteur ne contacte alors jamais le relais lui-même)
function absolutize(text, base) {
  const abs = u => { try { return new URL(u, base).href; } catch { return u; } };
  return text.split(/\r?\n/).map(l => !l || l.startsWith('#') ? l.replace(/URI="([^"]+)"/g, (_, u) => 'URI="' + abs(u) + '"') : abs(l)).join('\n');
}

// Mode ordinateur : les listes de lecture passent par nous, nettoyées (sans balises Twitch propres) pour le lecteur de Stremio PC.
const pcOn = cfg => !!(cfg && cfg.pc && sealLib.available());
// Lecteurs mpv/ffmpeg (Nuvio, Stremio PC…) : Twitch envoie ses morceaux en « chunked » sans taille, ce qui peut les faire se reconnecter sans fin (option ffmpeg reconnect_streamed).
// Pour eux, les listes de qualité et les morceaux peuvent passer par un intermédiaire qui annonce la taille. Qui télécharge les morceaux ? (réglage « seg » de la personne)
//   direct : l'appareil, chez Twitch (aucune charge pour l'addon) · worker : SEGMENTS_ORIGIN (Cloudflare Worker, voir worker/) · addon : ce serveur (consomme sa bande passante)
//   addon : seulement avec une clé d'accès valide dans le profil (lib/akeys.js) ; SEGMENTS_ADDON=0 l'interdit à tout le monde
//   auto : direct, sauf pour les lecteurs mpv/ffmpeg (ou TWITCH_SEGMENTS_PROXY=1) qui passent par le worker s'il existe, sinon direct. TWITCH_SEGMENTS_PROXY=0 : toujours direct en auto.
const segOrigin = () => String(process.env.SEGMENTS_ORIGIN || '').replace(/\/+$/, '');
const segWorkerOk = () => /^https:\/\/[^\s/]+$/.test(segOrigin()) && sealLib.available();
const segAddonOk = () => process.env.SEGMENTS_ADDON !== '0';
const NOUA = { headers: {} }; // au moment de lister les sources, le lecteur n'est pas encore connu : seuls le réglage de la personne et les variables comptent
function segMode(req, cfg) { // 'direct' | 'worker' | 'addon'
  if (!sealLib.available()) return 'direct';
  const want = (cfg && cfg.seg) || 'auto', env = process.env.TWITCH_SEGMENTS_PROXY;
  const viaWorker = () => (segWorkerOk() ? 'worker' : 'direct');
  // la vidéo ne passe par CE serveur qu'avec une clé d'accès valide (créée dans le dashboard) ; sinon Cloudflare, ou direct
  const viaAddon = () => (segAddonOk() && akeys.check(cfg && cfg.akey).ok ? 'addon' : viaWorker());
  if (want === 'direct') return 'direct';
  if (want === 'worker') return viaWorker();
  if (want === 'addon') return viaAddon();
  if (env === '0') return 'direct';
  return env === '1' || /libmpv|mpv|ffmpeg|lavf/i.test(String((req.headers || {})['user-agent'] || '')) ? viaWorker() : 'direct';
}
const segExt = u => { const m = /\.(ts|mp4|m4s|aac|m4a|cmfv|cmfa)(?:$|\?)/i.exec(String(u).split('#')[0]); return m ? '.' + m[1].toLowerCase() : ''; };
const segmentId = u => crypto.createHash('sha256').update(u.split(/[?#]/, 1)[0]).digest('hex');
// Le chemin d'un segment HLS reste stable quand sa cible chiffrée est renouvelée.
const segUrl = (origin, base, u, mode, trace) => (mode === 'worker' ? segOrigin() : origin + base) + '/s/' + segmentId(u) + segExt(u) + '?t=' + sealLib.seal(playbackLog.tag(u, mode === 'addon' ? trace : null));
function viaAddonSegments(text, origin, base, mode, trace) { // morceaux et segment d'initialisation → adresses de l'addon (ou du worker)
  return text.split(/\r?\n/).map(l => {
    if (/^#EXT-X-(MAP|KEY|PART|PRELOAD-HINT):/.test(l)) return l.replace(/URI="(https?:[^"]+)"/g, (_, u) => 'URI="' + segUrl(origin, base, u, mode, trace) + '"');
    return /^https?:\/\//.test(l) ? segUrl(origin, base, l.trim(), mode, trace) : l;
  }).join('\n');
}
const pcUrl = (origin, base, u, mode) => (mode === 'worker' ? segOrigin() : origin + base) + '/m/' + sealLib.seal(u) + '.m3u8';
function liveMediaUrl(origin, base, url, login, v, tier, trace) {
  const marker = [login, v.h || 0, v.bw || 0, v.codec || '', tier].join('~');
  // La décision anti-pub est prise par l'addon. Le mode de téléchargement des segments reste celui du profil.
  return pcUrl(origin, base, playbackLog.tag(url + '#live=' + marker, trace, v), 'direct');
}
function pcMaster(text, origin, base, mode, login, tier, trace) {
  const L = text.split(/\r?\n/), out = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i].startsWith('#EXT-X-MEDIA')) continue;
    if (L[i].startsWith('#EXT-X-STREAM-INF')) {
      const u = L[i + 1] || '';
      if (/audio_only/i.test(L[i] + u) || !/RESOLUTION=/.test(L[i])) { i++; continue; }
      let url = u;
      if (/^https?:/.test(u)) {
        const h = Number(L[i].match(/RESOLUTION=\d+x(\d+)/)?.[1] || 0);
        const bw = Number(L[i].match(/(?:^|[:,])BANDWIDTH=(\d+)/)?.[1] || 0);
        const fps = Math.round(Number(L[i].match(/FRAME-RATE=([\d.]+)/)?.[1] || 0));
        const variant = { h, bw, fps, codec: cfgLib.videoCodec(L[i]) };
        url = login ? liveMediaUrl(origin, base, u, login, variant, tier, trace) : pcUrl(origin, base, playbackLog.tag(u, mode === 'worker' ? null : trace, variant), mode);
      }
      out.push(L[i].replace(/,?AUDIO="[^"]*"/, '').replace(/,?VIDEO="[^"]*"/, ''), url); i++;
    } else out.push(L[i]);
  }
  return out.join('\n');
}
// Une seule piste audio pour les lecteurs mpv/ffmpeg (AUDIO_SINGLE=1). Le son de Twitch est mélangé à chaque qualité vidéo ; mpv liste le son de chaque qualité (« Track 1 … Track 5 »).
// On ne laisse que la meilleure qualité permise (plafond de la personne déjà appliqué) : c'est celle que mpv lit par défaut, donc la lecture ne change pas, et il n'y a plus qu'une piste.
const MPV_RE = /libmpv|mpv|ffmpeg|lavf/i;
function oneAudio(text, req) {
  if (process.env.AUDIO_SINGLE !== '1' || !MPV_RE.test(String((req.headers || {})['user-agent'] || ''))) return text;
  const L = text.split(/\r?\n/); let best = -1, bw = -1;
  for (let i = 0; i < L.length; i++) {
    if (!L[i].startsWith('#EXT-X-STREAM-INF') || !/RESOLUTION=/.test(L[i]) || /audio_only/i.test(L[i] + (L[i + 1] || ''))) continue;
    const b = Number((L[i].match(/(?:^|[:,])BANDWIDTH=(\d+)/) || [])[1] || 0);
    if (b > bw) { bw = b; best = i; }
  }
  if (best < 0) return text;
  const grp = (L[best].match(/VIDEO="([^"]+)"/) || [])[1], out = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i].startsWith('#EXT-X-STREAM-INF')) { if (i === best) out.push(L[i], L[i + 1]); i++; continue; }
    if (/^#EXT-X-MEDIA:.*TYPE=VIDEO/.test(L[i]) && grp && !L[i].includes('GROUP-ID="' + grp + '"')) continue;
    out.push(L[i]);
  }
  return out.join('\n');
}
function cleanMedia(text) {
  return text.split(/\r?\n/).filter(l => !/^#EXT-X-(TWITCH-PREFETCH|DATERANGE|TWITCH-INFO|TWITCH-ELAPSED-SECS|TWITCH-TOTAL-SECS|SCTE35|CUE-OUT|CUE-OUT-CONT|CUE-IN)/.test(l) && !/^#EXT-X-PROGRAM-DATE-TIME/.test(l) && !(l[0] === '#' && /X-TV-TWITCH-AD|X-TTV-MAF-AD/.test(l)))
    .map(l => l.startsWith('#EXTINF:') && !l.endsWith(',live') ? l.replace(/,.*$/, '') + ',live' : l).join('\n'); // titre « Amazon… » des segments pub neutralisé
}
// Adresse publique de l'addon : PUBLIC_URL si définie, sinon déduite de la requête (http en local, https derrière un tunnel)
const originOf = req => {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const local = /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host);
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket && req.socket.encrypted ? 'https' : local ? 'http' : 'https');
  return proto + '://' + host;
};

/* ------------------------------------------------------------------ API officielle (catalogues) */
let app = null;
async function appToken() {
  const id = process.env.TWITCH_CLIENT_ID, secret = process.env.TWITCH_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (app && app.exp > Date.now()) return app;
  const r = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: 'client_credentials' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Twitch : identifiants refusés (vérifiez TWITCH_CLIENT_ID et TWITCH_CLIENT_SECRET)');
  app = { id, token: j.access_token, exp: Date.now() + (j.expires_in - 3600) * 1000 };
  return app;
}
async function helix(path, qs) {
  const a = await appToken();
  if (!a) throw new Error('Variables TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET non définies');
  const u = new URL('https://api.twitch.tv/helix' + path); Object.entries(qs || {}).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { headers: { 'Client-Id': a.id, Authorization: 'Bearer ' + a.token }, signal: AbortSignal.timeout(10000) });
  if (r.status === 401) { app = null; throw new Error('Twitch : jeton refusé, réessayez'); }
  if (!r.ok) throw new Error('Twitch (API) : HTTP ' + r.status);
  return (await r.json()).data || [];
}
const thumb = u => String(u || '').replace('{width}', '440').replace('{height}', '248');
const metaOf = s => ({
  id: 'twitch:' + s.user_login, type: 'tv', name: s.user_name, poster: thumb(s.thumbnail_url), posterShape: 'landscape', background: thumb(s.thumbnail_url),
  description: s.title + '\n\n🎮 ' + s.game_name + ' · 👁 ' + fmtN(s.viewer_count) + ' spectateurs', genres: s.game_name ? [s.game_name] : [], releaseInfo: '🔴 ' + fmtN(s.viewer_count) + ' 👁',
});

const fmtN = n => (n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',').replace(',0', '') + ' M' : n >= 1000 ? (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace('.', ',').replace(',0', '') + ' k' : String(n)); // 111882 → « 112 k »
const GAMES = ['Just Chatting', 'Fortnite', 'League of Legends', 'VALORANT', 'Counter-Strike', 'Garry\'s Mod', 'Grand Theft Auto V', 'Rocket League', 'Minecraft', 'Call of Duty: Warzone', 'World of Warcraft', 'Apex Legends', 'Rust', 'Overwatch 2', 'Teamfight Tactics', 'Escape from Tarkov', 'Dead by Daylight', 'Music', 'Sports']; // menu « jeu » de Stremio (la recherche accepte n'importe quel jeu)
const ALIAS = { gmod: 'Garry\'s Mod', gta: 'Grand Theft Auto V', gta5: 'Grand Theft Auto V', gtav: 'Grand Theft Auto V', lol: 'League of Legends', cs: 'Counter-Strike', cs2: 'Counter-Strike', csgo: 'Counter-Strike', wow: 'World of Warcraft', cod: 'Call of Duty: Warzone', warzone: 'Call of Duty: Warzone', tft: 'Teamfight Tactics', ow: 'Overwatch 2', overwatch: 'Overwatch 2', rl: 'Rocket League', valo: 'VALORANT', jc: 'Just Chatting', tarkov: 'Escape from Tarkov', dbd: 'Dead by Daylight' };
const byGame = (list, g, get) => (g ? list.filter(x => String(get(x) || '').toLowerCase().includes(g.toLowerCase())) : list);
const extraOf = e => new URLSearchParams(String(e || '').replace(/\.json$/, ''));
// Fiche d'une chaîne (photo, titre du live, jeu, spectateurs) via la même API publique que le site web de Twitch : aucune clé nécessaire.
const INFO_QUERY = 'query ChannelInfo($login: String!) { user(login: $login) { displayName login description profileImageURL(width: 300) bannerImageURL offlineImageURL stream { title viewersCount previewImageURL(width: 1280, height: 720) game { displayName } } } }';
const infoCache = new Map();
async function channelInfo(login, full = false) {
  const c = infoCache.get(login);
  if (c && c.exp > Date.now() && (!full || c.full)) return c.v;
  let v = null;
  try {
    const r = await fetch(GQL, { method: 'POST', headers: { 'Client-ID': GQL_CLIENT_ID, 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ operationName: 'ChannelInfo', variables: { login }, query: INFO_QUERY }), signal: AbortSignal.timeout(4000) });
    const u = r.ok ? ((await r.json().catch(() => ({}))).data || {}).user : null;
    if (u && u.login) v = { name: u.displayName || login, avatar: u.profileImageURL || '', banner: u.offlineImageURL || u.bannerImageURL || '', bio: u.description || '', live: !!u.stream, title: u.stream ? u.stream.title || '' : '', game: u.stream && u.stream.game ? u.stream.game.displayName : '', viewers: u.stream ? Number(u.stream.viewersCount) || 0 : 0, preview: u.stream ? u.stream.previewImageURL || '' : '' };
  } catch { /* sans fiche : on affiche une fiche simple */ }
  infoCache.set(login, { v, full: true, exp: Date.now() + (v ? 45000 : 10000) });
  if (infoCache.size > 300) infoCache.delete(infoCache.keys().next().value);
  return v;
}
const metaFromInfo = (login, i) => {
  const nb = i.viewers.toLocaleString('fr-FR'), live = 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-1280x720.jpg';
  return {
    id: 'twitch:' + login, type: 'tv', name: i.name, posterShape: 'landscape',
    poster: i.live ? live + '?t=' + Math.floor(Date.now() / 60000) : (i.preview || i.avatar || live), background: i.live ? live + '?t=' + Math.floor(Date.now() / 60000) : (i.preview || i.banner || i.avatar || undefined), ...(i.avatar ? { logo: i.avatar } : {}),
    description: i.live ? ((i.game ? '🎮 ' + i.game + ' · 👁 ' + nb + '\n\n' : '👁 ' + nb + '\n\n') + (i.title || '')).trim() : ('Hors ligne' + (i.bio ? '\n\n' + i.bio : '')),
    genres: i.game ? [i.game] : [], releaseInfo: i.live ? '🔴 ' + fmtN(i.viewers) + ' 👁' : i.name,
  };
};

// Chaînes suivies du compte Twitch lié au profil (jeton « auth-token » déjà utilisé pour le 1440p), via l'API du site web de Twitch.
const NODE_FIELDS = 'login displayName profileImageURL(width: 300) stream { title viewersCount previewImageURL(width: 640, height: 360) game { displayName } }';
const followQuery = (field, after) => 'query Followed { currentUser { login ' + field + '(first: 100' + (after ? ', after: "' + after + '"' : '') + ') { edges { cursor node { ' + NODE_FIELDS + ' } } pageInfo { hasNextPage } } } }';
// Autorisation retirée sur Twitch (ou jeton expiré) : on s'en souvient pour ne plus interroger Twitch avec ce jeton et on le note UNE fois dans le journal (niveau INFO, pas une erreur).
const revokedTok = new Map(); // empreinte du jeton -> { t, logged }
const REVOKED_MS = 6 * 36e5;
const tokKey = oauth => crypto.createHash('sha1').update(oauth).digest('hex').slice(0, 10);
function markRevoked(oauth) {
  const k = tokKey(oauth), r = revokedTok.get(k);
  if (!r || Date.now() - r.t >= REVOKED_MS) revokedTok.set(k, { t: Date.now(), logged: false });
  if (revokedTok.size > 200) revokedTok.delete(revokedTok.keys().next().value);
}
function checkRevoked(oauth) {
  const r = revokedTok.get(tokKey(oauth));
  if (r && Date.now() - r.t < REVOKED_MS) throw Object.assign(new Error('Twitch (suivis) : autorisation retirée'), { revoked: true });
}
function noteRevoked(e, pseudo, oauth) { // true si l'erreur vient d'une autorisation retirée (déjà notée dans le journal) : l'appelant ne la compte pas comme une erreur
  if (!e || !e.revoked) return false;
  const r = oauth && revokedTok.get(tokKey(oauth));
  if (r && !r.logged) { r.logged = true; store.log({ k: 'deconnexion', u: pseudo || undefined, msg: 'a retiré l\'autorisation de TwitchIO sur Twitch (ou son jeton a expiré) : ses chaînes suivies ne sont plus chargées tant qu\'il ne relie pas son compte' }); }
  return true;
}
const followCache = new Map();
async function followPage(oauth, field, after) {
  const r = await fetch(GQL, { method: 'POST', headers: { 'Client-ID': tokOf(oauth).cid, Authorization: 'OAuth ' + tokOf(oauth).raw, 'Content-Type': 'application/json', 'User-Agent': tokOf(oauth).ua, 'X-Device-Id': crypto.randomBytes(16).toString('hex') }, body: JSON.stringify({ operationName: 'Followed', query: followQuery(field, after) }), signal: AbortSignal.timeout(8000) });
  if (r.status === 401) { markRevoked(oauth); throw Object.assign(new Error('Twitch (suivis) : autorisation retirée ou jeton expiré (HTTP 401)'), { revoked: true }); }
  if (!r.ok) throw new Error('Twitch (suivis) : HTTP ' + r.status);
  const j = await r.json().catch(() => ({})), u = j && j.data && j.data.currentUser, conn = u && u[field];
  if (!conn) throw new Error('Twitch n\'a pas renvoyé les chaînes suivies' + (j && j.errors && j.errors[0] ? ' : ' + String(j.errors[0].message).slice(0, 120) : ' (compte non reconnu ?)'));
  return { edges: (conn.edges || []).filter(e => e && e.node && e.node.login), more: !!(conn.pageInfo && conn.pageInfo.hasNextPage) };
}
async function followedChannels(oauth) {
  const key = crypto.createHash('sha1').update(oauth).digest('hex').slice(0, 10), c = followCache.get(key);
  if (c && c.exp > Date.now()) return c.v;
  checkRevoked(oauth);
  const collect = async (field, maxPages) => { // toutes les pages (100 par page) : un compte peut suivre des centaines de chaînes
    const out = []; let after = '';
    for (let i = 0; i < maxPages; i++) { const pg = await followPage(oauth, field, after); out.push(...pg.edges.map(e => e.node)); if (!pg.more || !pg.edges.length) break; after = pg.edges[pg.edges.length - 1].cursor; if (!after) break; }
    return out;
  };
  let nodes;
  try { nodes = await collect('followedLiveUsers', 3); } // la liste « en direct » du site web de Twitch
  catch (e1) { if (e1.revoked) throw e1; try { nodes = (await collect('follows', 8)).filter(n => n.stream); } catch (e2) { throw new Error(e1.message + ' | ' + e2.message); } }
  const v = nodes.filter(n => n.stream).map(n => ({ login: n.login, info: { name: n.displayName || n.login, avatar: n.profileImageURL || '', banner: '', bio: '', live: true, title: n.stream.title || '', game: n.stream.game ? n.stream.game.displayName : '', viewers: Number(n.stream.viewersCount) || 0, preview: n.stream.previewImageURL || '' } }));
  v.sort((a, b) => b.info.viewers - a.info.viewers);
  followCache.set(key, { v, exp: Date.now() + 30000 });
  return v;
}

// Toutes les chaînes suivies (en ligne ou non), pour le catalogue « Mes rediffusions » : live d'abord (par spectateurs), puis ordre alphabétique.
const followAllCache = new Map();
async function followedAll(oauth) {
  const key = crypto.createHash('sha1').update(oauth).digest('hex').slice(0, 10), c = followAllCache.get(key);
  if (c && c.exp > Date.now()) return c.v;
  checkRevoked(oauth);
  const nodes = []; let after = '';
  for (let i = 0; i < 12; i++) { const pg = await followPage(oauth, 'follows', after); nodes.push(...pg.edges.map(e => e.node)); if (!pg.more || !pg.edges.length) break; after = pg.edges[pg.edges.length - 1].cursor; if (!after) break; }
  const v = nodes.map(n => ({ login: n.login, name: n.displayName || n.login, avatar: n.profileImageURL || '', live: !!n.stream, viewers: n.stream ? Number(n.stream.viewersCount) || 0 : 0 }))
    .sort((a, b) => (b.live - a.live) || (b.viewers - a.viewers) || a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  followAllCache.set(key, { v, exp: Date.now() + 300000 });
  if (followAllCache.size > 50) followAllCache.delete(followAllCache.keys().next().value);
  return v;
}

// Lives populaires et lives d'un jeu, via l'API publique du site web de Twitch (aucune clé nécessaire).
const STREAM_NODE = 'title viewersCount previewImageURL(width: 640, height: 360) game { displayName } broadcaster { login displayName profileImageURL(width: 300) }';
const streamsCache = new Map();
async function gqlRaw(query, signal = AbortSignal.timeout(8000)) {
  const r = await fetch(GQL, { method: 'POST', headers: { 'Client-ID': GQL_CLIENT_ID, 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ query }), signal });
  if (!r.ok) throw new Error('Twitch (lives) : HTTP ' + r.status);
  const j = await r.json().catch(() => ({}));
  if (!j.data) throw new Error('Twitch n\'a pas renvoyé de lives' + (j.errors && j.errors[0] ? ' : ' + String(j.errors[0].message).slice(0, 120) : ''));
  return j.data;
}
const alertSearchCache = new Map();
async function searchAlertChannels(term) {
  const query = term.trim().toLowerCase();
  if (query.length < 2 || query.length > 60 || !/^[\p{L}\p{N}_ .-]+$/u.test(query)) return [];
  const cached = alertSearchCache.get(query);
  if (cached && cached.exp > Date.now()) return cached.channels;
  const found = new Map();
  try {
    const data = await gqlRaw('query { searchFor(userQuery: ' + JSON.stringify(query) + ', platform: "web") { channels { edges { item { ... on User { login displayName profileImageURL(width: 70) stream { id } } } } } } }');
    for (const edge of data.searchFor?.channels?.edges || []) {
      const item = edge?.item;
      if (item && LOGIN_RE.test(item.login || '')) found.set(item.login, { login: item.login, name: item.displayName || item.login, avatar: item.profileImageURL || '', live: !!item.stream });
    }
  } catch {
    if (process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET) {
      const results = await helix('/search/channels', { query, first: 12 }).catch(() => []);
      for (const item of results) {
        const login = item.broadcaster_login;
        if (LOGIN_RE.test(login || '')) found.set(login, { login, name: item.display_name || login, avatar: item.thumbnail_url || '', live: !!item.is_live });
      }
    }
  }
  if (!found.size && LOGIN_RE.test(query)) {
    const info = await channelInfo(query);
    if (info) found.set(query, { login: query, name: info.name, avatar: info.avatar, live: info.live });
  }
  const channels = [...found.values()].slice(0, 12);
  alertSearchCache.set(query, { channels, exp: Date.now() + (channels.length ? 60000 : 10000) });
  if (alertSearchCache.size > 100) alertSearchCache.delete(alertSearchCache.keys().next().value);
  return channels;
}
const alertSchedules = new Map();
async function alertSchedule(login) {
  const cached = alertSchedules.get(login);
  if (cached && cached.exp > Date.now()) return cached.value;
  let segments;
  try {
    const { user } = await gqlRaw('query { user(login: ' + JSON.stringify(login) + ') { id channel { schedule { segments { id title startAt endAt } } } } }');
    segments = user?.channel?.schedule?.segments;
    if (user?.id && process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET) {
      const schedule = await helix('/schedule', { broadcaster_id: user.id, first: 12 }).catch(() => null);
      if (Array.isArray(schedule?.segments)) {
        segments = schedule.segments.filter(s => !s.canceled_until).map(s => ({
          id: s.id, title: s.title, startAt: s.start_time, endAt: s.end_time, game: s.category?.name,
        }));
      }
    }
  } catch { return { available: false, events: [] }; }
  const value = {
    available: true,
    events: (segments || []).filter(s => s && Date.parse(s.startAt) > 0 && Date.parse(s.endAt) > Date.now())
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt)).slice(0, 12),
  };
  alertSchedules.set(login, { value, exp: Date.now() + 120000 });
  if (alertSchedules.size > 150) alertSchedules.delete(alertSchedules.keys().next().value);
  return value;
}
const alerts = createAlerts({
  async scan(logins) {
    const result = new Map();
    for (let offset = 0; offset < logins.length; offset += 12) {
      const batch = logins.slice(offset, offset + 12);
      const fields = batch.map((login, i) => 'u' + i + ': user(login: ' + JSON.stringify(login) + ') { displayName stream { id createdAt title game { displayName } } }');
      const data = await gqlRaw('query { ' + fields.join(' ') + ' }').catch(() => null);
      if (!data) continue;
      batch.forEach((login, i) => {
        const user = data['u' + i];
        if (user) result.set(login, { name: user.displayName || login, id: user.stream?.id, startedAt: user.stream?.createdAt, title: user.stream?.title, game: user.stream?.game?.displayName || '' });
      });
    }
    return result;
  },
});
const toLive = n => n && n.broadcaster && n.broadcaster.login ? { login: n.broadcaster.login, info: { name: n.broadcaster.displayName || n.broadcaster.login, avatar: n.broadcaster.profileImageURL || '', banner: '', bio: '', live: true, title: n.title || '', game: n.game ? n.game.displayName : '', viewers: Number(n.viewersCount) || 0, preview: n.previewImageURL || '' } } : null;
// Les infos des lives déjà reçues pour un catalogue servent aussi aux vignettes : évite ~60 requêtes Twitch supplémentaires par affichage du catalogue
function seedInfo(list) {
  const now = Date.now();
  for (const x of list || []) { const c = infoCache.get(x.login); if (!c || !c.v || c.exp < now) infoCache.set(x.login, { v: x.info, exp: now + 45000 }); }
  while (infoCache.size > 300) infoCache.delete(infoCache.keys().next().value);
}
// Lives sans jeu choisi. Twitch renvoie parfois une liste vide pour la requête globale « streams » (c'était le cas de « Lives par jeu » et « Lives en français » : 0 chaîne pour tout le monde) :
// on essaie la requête telle quelle, puis triée par spectateurs, puis on regroupe les lives des jeux les plus regardés (les requêtes par jeu, elles, fonctionnent).
const byViewers = (a, b) => b.info.viewers - a.info.viewers;
async function gamesMerge(opt, per) {
  const rs = await Promise.all(GAMES.slice(0, 14).map(g => gqlRaw('query { game(name: ' + JSON.stringify(g) + ') { streams(first: ' + per + opt + ') { edges { node { ' + STREAM_NODE + ' } } } } }').then(d => ((d.game || {}).streams || {}).edges || []).catch(() => [])));
  const seen = new Set(), out = [];
  for (const e of rs.flat()) { const l = toLive(e && e.node); if (l && !seen.has(l.login)) { seen.add(l.login); out.push(l); } }
  return out.sort(byViewers).slice(0, 60);
}
async function topLives() {
  const q = o => 'query { streams(first: 60' + o + ') { edges { node { ' + STREAM_NODE + ' } } } }';
  for (const o of [', options: { sort: VIEWER_COUNT }', '']) { // trié par spectateurs d'abord : sans tri, Twitch renvoie un ordre quelconque et les plus gros lives manquent
    try { const v = (((await gqlRaw(q(o))).streams || {}).edges || []).map(e => toLive(e && e.node)).filter(Boolean).sort(byViewers); if (v.length) return v; } catch { /* essai suivant */ }
  }
  return gamesMerge('', 30);
}
async function liveStreams(game) { // game vide = les plus regardés de tout Twitch ; null si le jeu n'existe pas
  const k = game.toLowerCase(), c = streamsCache.get(k);
  if (c && c.exp > Date.now()) return c.v;
  let edges, v;
  if (!game) v = await topLives();
  else {
    const rs = await Promise.all([...new Set([game, game.toLowerCase(), game.toUpperCase()])].map(name => gqlRaw('query { game(name: ' + JSON.stringify(name) + ') { streams(first: 60) { edges { node { ' + STREAM_NODE + ' } } } } }').catch(() => ({}))));
    const g = rs.map(r => r.game).find(Boolean); if (g) edges = (g.streams || {}).edges || [];
  }
  if (!v) v = edges ? edges.map(e => toLive(e && e.node)).filter(Boolean).sort((a, b) => b.info.viewers - a.info.viewers) : null;
  seedInfo(v);
  streamsCache.set(k, { v, exp: Date.now() + 30000 });
  if (streamsCache.size > 80) streamsCache.delete(streamsCache.keys().next().value);
  return v;
}
// Lives en français : filtre de langue de Twitch (la langue est une valeur « enum » : FR sans guillemets). Une liste vide est un résultat valide (aucun live français pour ce jeu).
// Si Twitch refuse le filtre, repli : on lit la langue de chaque chaîne parmi les 100 premières et on garde le français.
let frErr = '';
async function frenchStreams(game) {
  const key = 'fr|' + game.toLowerCase(), c = streamsCache.get(key);
  if (c && c.exp > Date.now()) return c.v;
  const edgesOf = d => (game ? d.game && d.game.streams && d.game.streams.edges : d.streams && d.streams.edges) || [];
  const run = (opt, node) => gqlRaw(game ? 'query { game(name: ' + JSON.stringify(game) + ') { streams' + opt + ' { edges { node { ' + node + ' } } } } }' : 'query { streams' + opt + ' { edges { node { ' + node + ' } } } }');
  const toL = edges => edges.map(e => toLive(e && e.node)).filter(Boolean).sort((a, b) => b.info.viewers - a.info.viewers);
  let v = null; const errs = [];
  // d'abord triés par spectateurs côté Twitch (sinon on ne reçoit que 100 lives dans un ordre quelconque et les plus gros, comme Squeezie, peuvent manquer), puis sans tri en repli
  for (const o of ['{ broadcasterLanguages: [FR], sort: VIEWER_COUNT }', '{ broadcasterLanguages: [FR] }']) {
    try { v = toL(edgesOf(await run('(first: 100, options: ' + o + ')', STREAM_NODE))); break; }
    catch (e) { errs.push('filtre de langue : ' + String(e.message).slice(0, 110)); }
  }
  if (!v) {
    try { v = toL(edgesOf(await run('(first: 100)', STREAM_NODE + ' broadcaster { broadcastSettings { language } }')).filter(e => e && e.node && e.node.broadcaster && e.node.broadcaster.broadcastSettings && /^fr/i.test(String(e.node.broadcaster.broadcastSettings.language || '')))); }
    catch (e) { errs.push('langue des chaînes : ' + String(e.message).slice(0, 110)); }
  }
  if (!game && (!v || !v.length)) { try { const m = await gamesMerge(', options: { broadcasterLanguages: [FR] }', 40); if (m.length) v = m; } catch (e) { errs.push('regroupement par jeu : ' + String(e.message).slice(0, 110)); } } // requête globale vide : on regroupe les lives français des jeux les plus regardés
  if (v) seedInfo(v);
  frErr = v ? '' : errs.join(' | ');
  streamsCache.set(key, { v, exp: Date.now() + (v ? 30000 : 10000) });
  if (streamsCache.size > 80) streamsCache.delete(streamsCache.keys().next().value);
  return v;
}

async function jellyfinChannels(lists, oauth, pseudo) {
  const loads = await Promise.allSettled(lists.map(async key => {
    if (key === 'suivies') {
      try { return await followedAll(oauth); }
      catch (e) { noteRevoked(e, pseudo, oauth); throw e; }
    }
    const lives = key === 'fr' ? await frenchStreams('') : await liveStreams('');
    if (!lives || (key === 'top' && !lives.length)) throw new Error('Catalogue Twitch indisponible');
    return lives.map(({ login, info }) => ({
      login, name: info.name, avatar: info.avatar,
      live: { title: info.title, game: { displayName: info.game } },
    }));
  }));
  if (loads.every(result => result.status === 'rejected')) throw loads[0].reason;
  const channels = new Map();
  loads.forEach((result, i) => {
    if (result.status !== 'fulfilled') return;
    const { label, limit } = jellyfin.LISTS[lists[i]];
    const list = result.value.filter(c => LOGIN_RE.test(c.login)).slice(0, limit);
    for (const channel of list) {
      const previous = channels.get(channel.login);
      if (previous) {
        if (typeof channel.live === 'object') previous.live = channel.live;
      } else {
        channels.set(channel.login, { ...channel, group: label });
      }
    }
  });
  return [...channels.values()];
}
// Bibliothèques du serveur façon Jellyfin (lib/jellyfin-api.js) : seulement les chaînes en direct.
async function jellyfinLibrary(profileId, key) {
  const profile = await loadProfile(profileId);
  if (!profile || !(await jellyfinLibrary.enabled(profileId, key, profile))) return [];
  if (key === 'rediffs') { // chaînes suivies (en ligne ou non), sinon les lives français du moment
    const token = profile.cfg.tok && sealLib.open(profile.cfg.tok);
    if (token && FEAT.followed) {
      try { return (await followedAll(token)).map(c => ({ login: c.login, info: c })); }
      catch (e) { noteRevoked(e, profile.pseudo, token); throw e; }
    }
    return (await frenchStreams('')) || [];
  }
  if (key === 'suivies') {
    const oauth = sealLib.open(profile.cfg.tok);
    try { return (await followedChannels(oauth)).filter(x => x.info.live); }
    catch (e) { noteRevoked(e, profile.pseudo, oauth); throw e; }
  }
  return ((key === 'fr' ? await frenchStreams('') : await liveStreams('')) || []).slice(0, jellyfin.LISTS[key].limit);
}
jellyfinLibrary.enabled = async (profileId, key, loaded) => {
  if (key === 'rediffs') return !!(FEAT.vods && sealLib.available());
  if (key !== 'suivies') return !!FEAT.catalog;
  const profile = loaded || await loadProfile(profileId);
  return !!(FEAT.followed && profile?.cfg.tok && sealLib.open(profile.cfg.tok));
};
let jellyfinApiHandler;
const jellyfinApi = (...args) => (jellyfinApiHandler ||= createJellyfinApi({
  store, loadProfile, library: jellyfinLibrary, channelInfo, channelVods, readBody, originOf, idRe: ID_RE,
}))(...args);
const norm = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, '');
const gameOf = async q => { const k = norm(q); if (k.length < 3) return null; if (ALIAS[k]) return ALIAS[k]; const L = await Promise.race([gameList(), new Promise(r => setTimeout(() => r(GAMES), 2500))]); return L.find(x => norm(x) === k) || L.find(x => norm(x).includes(k)) || null; }; // null : ce n'est pas un jeu connu → recherche de chaîne
const withTimeout = (p, ms, fb) => Promise.race([p, new Promise(r => setTimeout(() => r(fb), ms))]);
// Affiche des lives avec le jeu et les spectateurs dessinés dessus (image SVG générée par l'addon, vignette incluse). Désactivable : variable POSTER_OVERLAY=0.
const POSTER_OVERLAY = process.env.POSTER_OVERLAY !== '0';
const xmlEsc = t => String(t || '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const clip = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const posterCache = new Map();
const pictureCache = new Map(), pictureBusy = new Map();
const IMAGE_LIMIT = 600000;

async function fetchPosterPicture(value, signal) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !/(^|\.)jtvnw\.net$/.test(url.hostname)) return null;
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'error', signal });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/^image\/(jpeg|png|webp)$/.test(type) || Number(r.headers.get('content-length')) > IMAGE_LIMIT) {
      await r.body?.cancel();
      return null;
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of r.body) {
      length += chunk.length;
      if (length > IMAGE_LIMIT) return null;
      chunks.push(chunk);
    }
    return length ? { type, data: Buffer.concat(chunks, length) } : null;
  } catch { return null; }
}

async function posterPicture(login) {
  const cached = pictureCache.get(login);
  if (cached?.expires > Date.now()) return cached.picture;
  if (pictureBusy.has(login)) return pictureBusy.get(login);
  if (pictureBusy.size >= 32) return null;
  const job = (async () => {
    const known = infoCache.get(login);
    const info = known?.exp > Date.now() ? known.v : await channelInfo(login);
    const live = info?.live;
    const signal = AbortSignal.timeout(3000);
    const current = 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-440x248.jpg?t=' + Math.floor(Date.now() / 30000);
    let preview = live ? await fetchPosterPicture(info.preview || current, signal) : null;
    if (!preview && live && info.preview) preview = await fetchPosterPicture(current, signal);
    let picture = preview || await fetchPosterPicture(info?.avatar, AbortSignal.timeout(2000));
    if (picture) {
      picture = { ...picture, live: Boolean(preview), info };
      pictureCache.set(login, { picture, expires: Date.now() + (live ? 30000 : 15000) });
      while (pictureCache.size > 80) pictureCache.delete(pictureCache.keys().next().value);
    }
    return picture;
  })().finally(() => pictureBusy.delete(login));
  pictureBusy.set(login, job);
  return job;
}

async function posterSvg(login) {
  const c = posterCache.get(login);
  if (c && c.exp > Date.now()) return c.v;
  const picture = await posterPicture(login);
  if (!picture?.live) return null;
  const { info } = picture;
  const img = 'data:' + picture.type + ';base64,' + picture.data.toString('base64');
  const FONT = 'font-family="Segoe UI,Roboto,Helvetica,Arial,sans-serif"';
  const game = clip(info.game, 26), nb = fmtN(info.viewers), tw = nb.length * 11.4, ex = Math.round(58 + tw + 21), pw = ex + 11 + 17; // badge spectateurs : pastille rouge + nombre + œil (dessinés, pas d'emoji : même rendu partout)
  const gw = Math.round(game.length * 12.4 + 46);
  const v = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="640" height="360" viewBox="0 0 640 360">' +
    '<defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.78"/></linearGradient>' +
    '<linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.5"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs>' +
    '<image href="' + img + '" xlink:href="' + img + '" x="0" y="0" width="640" height="360" preserveAspectRatio="xMidYMid slice"/>' +
    '<rect x="0" y="0" width="640" height="110" fill="url(#t)"/><rect x="0" y="220" width="640" height="140" fill="url(#b)"/>' +
    '<rect x="16" y="16" rx="21" ry="21" width="' + pw + '" height="42" fill="#0e0e10" fill-opacity="0.72"/>' +
    '<circle cx="39" cy="37" r="12" fill="#eb0400" fill-opacity="0.28"/><circle cx="39" cy="37" r="6.5" fill="#ff2d2a"/>' +
    '<text x="58" y="45" ' + FONT + ' font-size="23" font-weight="700" fill="#fff">' + xmlEsc(nb) + '</text>' +
    '<g transform="translate(' + ex + ' 37)" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M-11 0 C-6 -8 6 -8 11 0 C6 8 -6 8 -11 0 Z"/><circle r="3.4" fill="#fff" stroke="none"/></g>' +
    (game ? '<rect x="16" y="302" rx="21" ry="21" width="' + gw + '" height="42" fill="#0e0e10" fill-opacity="0.72"/><circle cx="38" cy="323" r="6" fill="#a970ff"/>' +
      '<text x="54" y="331" ' + FONT + ' font-size="23" font-weight="600" fill="#fff">' + xmlEsc(game) + '</text>' : '') + '</svg>';
  posterCache.set(login, { v, exp: Date.now() + 30000 });
  if (posterCache.size > 150) posterCache.delete(posterCache.keys().next().value);
  return v;
}
// Même affiche en JPEG pour Stremio mobile (qui n'affiche pas les SVG) : lib/posterimg.js, sans dépendance. Cache court et borné, une seule génération à la fois par chaîne.
const posterImg = require('./lib/posterimg');
// Vignettes SVG (PC) : comme pour le JPEG des mobiles, au plus 4 générations en même temps et une seule par chaîne.
// Sans cette limite, un catalogue de 60 lives lançait 60 générations d'un coup (infos + image de chaque chaîne) : l'affichage restait « en chargement » sur PC.
// En cas d'affluence, la route sert la vignette brute sans attendre le rendu du badge.
const posterSvgBusy = new Map(); let posterSvgRun = 0;
async function posterSvgLimited(login) {
  const c = posterCache.get(login);
  if (c && c.exp > Date.now()) return c.v;
  if (posterSvgBusy.has(login)) return posterSvgBusy.get(login);
  if (posterSvgRun >= 4) return null;
  posterSvgRun++;
  const job = posterSvg(login).catch(() => null).finally(() => { posterSvgBusy.delete(login); posterSvgRun--; });
  posterSvgBusy.set(login, job);
  return job;
}
const posterJpgCache = new Map(), posterJpgBusy = new Map();
let posterJpgRun = 0;
async function posterJpeg(login) {
  const c = posterJpgCache.get(login);
  if (c && c.exp > Date.now()) return c.v;
  if (posterJpgBusy.has(login)) return posterJpgBusy.get(login);
  if (posterJpgRun >= 3) return null; // trop de générations en cours : vignette simple pour celle-ci
  posterJpgRun++;
  const job = (async () => {
    const picture = await posterPicture(login);
    if (!picture?.live || picture.type !== 'image/jpeg') return null;
    const v = posterImg.poster(picture.data, fmtN(picture.info.viewers), picture.info.game); // null si JPEG progressif ou illisible
    if (v) { posterJpgCache.set(login, { v, exp: Date.now() + 45000 }); while (posterJpgCache.size > 60) posterJpgCache.delete(posterJpgCache.keys().next().value); }
    return v;
  })().catch(() => null).finally(() => { posterJpgBusy.delete(login); posterJpgRun--; });
  posterJpgBusy.set(login, job);
  return job;
}
// remplace l'affiche des lives d'un catalogue par l'affiche avec le jeu et les spectateurs
const badge = (metas, req) => !POSTER_OVERLAY ? metas : metas.map(m => /^twitch:[a-z0-9_]{3,25}$/.test(m.id || '') && String(m.releaseInfo || '').startsWith('🔴') ? { ...m, poster: originOf(req) + '/poster/' + m.id.slice(7) + '.svg?v=2-' + Math.floor(Date.now() / 30000) } : m);
const catalogMeta = x => { const m = metaFromInfo(x.login, x.info); delete m.logo; return { ...m, background: undefined, name: x.info.name, releaseInfo: '🔴 ' + fmtN(x.info.viewers) + ' 👁' }; };

// Menu « Genre » : les catégories les plus regardées de Twitch (liste récupérée sans clé, gardée 6 h), complétées par la liste fixe.
let gamesCache = { v: null, exp: 0 };
async function gameList() {
  if (gamesCache.v && gamesCache.exp > Date.now()) return gamesCache.v;
  let names = [];
  try { const d = await gqlRaw('query { games(first: 100) { edges { node { displayName } } } }'); names = ((d.games || {}).edges || []).map(e => e && e.node && e.node.displayName).filter(Boolean); } catch { /* liste fixe */ }
  const v = [...new Set([...names, ...GAMES])].slice(0, 150);
  gamesCache = { v: names.length ? v : null, exp: Date.now() + (names.length ? 6 * 3600e3 : 120e3) };
  return names.length ? v : GAMES;
}
// Rediffusions (VOD) : une chaîne = une série, ses rediffs = les épisodes d'une saison.
const VIDEO_NODE = 'id title publishedAt lengthSeconds viewCount previewThumbnailURL(width: 640, height: 360) game { displayName }';
const vodCache = new Map();
// Logo d'une chaîne pour les rediffs : l'avatar Twitch, sauf s'il est absent ou s'il contient un faux damier « transparent » (image mal exportée) :
// on prend alors le logo de la chaîne YouTube liée sur sa page Twitch, et à défaut l'avatar tel quel.
const logoCache = new Map();
function checkerPng(buf) { // true si le coin haut-gauche d'un PNG est un damier gris/blanc cuit dans l'image
  try {
    if (buf.length < 64 || buf.readUInt32BE(0) !== 0x89504e47) return false;
    let pos = 8, w = 0, h = 0, depth = 0, ct = 0, il = 0; const idat = [];
    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
      if (type === 'IHDR') { w = buf.readUInt32BE(pos + 8); h = buf.readUInt32BE(pos + 12); depth = buf[pos + 16]; ct = buf[pos + 17]; il = buf[pos + 20]; }
      else if (type === 'IDAT') idat.push(buf.subarray(pos + 8, pos + 8 + len));
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    const bpp = ct === 2 ? 3 : ct === 6 ? 4 : 0;
    if (!bpp || depth !== 8 || il || w < 64 || h < 64) return false;
    const raw = require('zlib').inflateSync(Buffer.concat(idat)), stride = w * bpp, rows = 48, px = [];
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < rows; y++) {
      const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let add = 0;
        if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1;
        else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        line[i] = (line[i] + add) & 255;
      }
      for (let x = 0; x < 48; x++) px.push([line[x * bpp], line[x * bpp + 1], line[x * bpp + 2], bpp === 4 ? line[x * bpp + 3] : 255]);
      prev = line;
    }
    let grey = 0, white = 0, mid = 0;
    for (const [r, g, b, al] of px) { if (al < 250 || Math.abs(r - g) > 6 || Math.abs(g - b) > 6) continue; grey++; if (r >= 244) white++; else if (r >= 190 && r <= 232) mid++; }
    return grey > px.length * 0.85 && white > px.length * 0.25 && mid > px.length * 0.25;
  } catch { return false; }
}
async function channelSocials(login) {
  const d = await gqlRaw('query { user(login: ' + JSON.stringify(login) + ') { channel { socialMedias { name url } } } }');
  const socials = d.user?.channel?.socialMedias;
  return Array.isArray(socials) ? socials : [];
}
async function youtubeLogo(login) {
  try {
    const yt = (await channelSocials(login)).map(x => x && x.url).find(u => /^https?:\/\/(www\.|m\.)?youtube\.com\//i.test(u || ''));
    if (!yt) return '';
    const r = await fetch(yt, { headers: { 'User-Agent': UA, 'Accept-Language': 'fr-FR,fr;q=0.9' }, signal: AbortSignal.timeout(5000) });
    const html = r.ok ? (await r.text()).slice(0, 400000) : '';
    const m = /<meta property="og:image" content="([^"]+)"/i.exec(html);
    return m && /^https:\/\/(yt3\.(googleusercontent|ggpht)\.com|lh\d\.googleusercontent\.com)\//.test(m[1]) ? m[1] : '';
  } catch { return ''; }
}
async function channelLogo(login, avatar) {
  const c = logoCache.get(login);
  if (c && c.exp > Date.now()) return c.v;
  let v = avatar || '';
  try {
    let bad = !avatar;
    if (avatar) { const r = await fetch(avatar, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(3500) }); bad = r.ok ? checkerPng(Buffer.from(await r.arrayBuffer())) : true; }
    if (bad) v = (await youtubeLogo(login)) || avatar || '';
  } catch { /* on garde l'avatar */ }
  logoCache.set(login, { v, exp: Date.now() + 6 * 3600000 });
  if (logoCache.size > 500) logoCache.delete(logoCache.keys().next().value);
  return v;
}
async function channelVods(login) {
  const c = vodCache.get(login);
  if (c && c.exp > Date.now()) return c.v;
  const userQuery = fields => gqlRaw('query { user(login: ' + JSON.stringify(login) + ') { ' + fields + ' } }');
  const { user: u } = await userQuery('id displayName login description profileImageURL(width: 300) offlineImageURL bannerImageURL a: videos(first: 30, type: ARCHIVE, sort: TIME) { edges { node { ' + VIDEO_NODE + ' } } } h: videos(first: 10, type: HIGHLIGHT, sort: TIME) { edges { node { ' + VIDEO_NODE + ' } } }');
  const nodes = connection => (connection?.edges || []).map(e => e?.node).filter(n => n?.id);
  const v = u ? { logo: '', login: u.login || login, name: u.displayName || login, avatar: u.profileImageURL || '', banner: u.bannerImageURL || u.offlineImageURL || '', bio: u.description || '', archives: nodes(u.a), highlights: nodes(u.h) } : null;
  if (v && !v.archives.length && !v.highlights.length) {
    // Le filtre par type peut renvoyer une fiche vide. Demande la liste générale, puis trie les vidéos ici.
    const other = await userQuery('videos(first: 40, sort: TIME) { edges { node { ' + VIDEO_NODE + ' broadcastType } } }').catch(() => null);
    const videos = nodes(other?.user?.videos);
    v.archives = videos.filter(n => n.broadcastType === 'ARCHIVE').slice(0, 30);
    v.highlights = videos.filter(n => n.broadcastType === 'HIGHLIGHT').slice(0, 10);
    if (!v.archives.length && !v.highlights.length && u.id && process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET) {
      const fromHelix = await helix('/videos', { user_id: u.id, first: 40, sort: 'time' }).catch(() => []);
      const episode = n => ({
        id: n.id, title: n.title, publishedAt: n.published_at, viewCount: n.view_count,
        previewThumbnailURL: (n.thumbnail_url || '').replace('%{width}', '640').replace('%{height}', '360'),
        lengthSeconds: [...String(n.duration || '').matchAll(/(\d+)([hms])/g)].reduce((s, [, count, unit]) => s + Number(count) * { h: 3600, m: 60, s: 1 }[unit], 0),
      });
      v.archives = fromHelix.filter(n => n.id && n.type === 'archive').slice(0, 30).map(episode);
      v.highlights = fromHelix.filter(n => n.id && n.type === 'highlight').slice(0, 10).map(episode);
    }
  }
  if (v) v.logo = await channelLogo(v.login, v.avatar);
  const hasVideos = v && (v.archives.length || v.highlights.length);
  vodCache.set(login, { v, exp: Date.now() + (hasVideos ? 120000 : 15000) });
  if (vodCache.size > 100) vodCache.delete(vodCache.keys().next().value);
  return v;
}
const parisDay = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }); // AAAA-MM-JJ
const ago = d => { // « aujourd'hui », « hier », « il y a 3 j », « il y a 2 sem », puis la date
  const t = new Date(d); if (isNaN(t)) return '';
  const n = Math.round((Date.parse(parisDay(Date.now())) - Date.parse(parisDay(t))) / 864e5);
  return n <= 0 ? "aujourd'hui" : n === 1 ? 'hier' : n < 7 ? 'il y a ' + n + ' j' : n < 35 ? 'il y a ' + Math.floor(n / 7) + ' sem' : t.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
};
const dur = s => { s = Number(s) || 0; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? h + ' h ' + String(m).padStart(2, '0') : m + ' min'; };
const vodTitle = title => (title || '').trim().replace(/(?:^|\s)![\w-]+(?:\s+![\w-]+)*$/u, '').trimEnd();
const SOCIAL_HOSTS = new Map([
  ['youtube.com', 'YouTube'], ['youtu.be', 'YouTube'],
  ['x.com', 'X'], ['twitter.com', 'X'],
  ['instagram.com', 'Instagram'],
  ['discord.gg', 'Discord'], ['discord.com', 'Discord'],
  ['facebook.com', 'Facebook'], ['fb.me', 'Facebook'],
  ['tiktok.com', 'TikTok'],
]);
// Liens publiés dans l'onglet À propos de Garryschool, utilisés si Twitch renvoie une liste vide.
const GARRYSCHOOL_SOCIALS = [
  'https://www.youtube.com/user/garryschool',
  'https://twitter.com/garryschool',
  'https://www.instagram.com/garryschool/',
  'https://discord.gg/garryschool',
  'https://www.facebook.com/garryschool/',
].map(url => ({ url }));
function vodSocialLinks(socials) {
  const links = new Map();
  for (const social of socials) {
    let url;
    try { url = new URL(social?.url); } catch { continue; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) continue;
    const name = SOCIAL_HOSTS.get(url.hostname.replace(/^(?:www|m|mobile)\./, ''));
    if (name && !links.has(name)) links.set(name, { name, category: 'Réseaux', url: url.href });
  }
  return [...links.values()];
}
async function vodChannelSocials(login) {
  // Requête enregistrée utilisée par la page Twitch pour afficher les réseaux de la chaîne.
  try {
    const r = await fetch(GQL, {
      method: 'POST',
      headers: { 'Client-ID': GQL_CLIENT_ID, 'Content-Type': 'application/json', 'User-Agent': UA },
      signal: AbortSignal.timeout(1200),
      body: JSON.stringify({
        operationName: 'ChannelRoot_SocialMediaSpace',
        variables: { channelLogin: login },
        extensions: { persistedQuery: { version: 1, sha256Hash: '3cc9b2fc1ce60c0d0bd271e795e6c9d0baef0d7cb8a0f130c5311f4d045157da' } },
      }),
    });
    if (r.ok) {
      const data = await r.json();
      const socials = data?.data?.user?.channel?.socialMedias;
      if (Array.isArray(socials) && socials.length) return socials;
    }
  } catch { /* utilise la requête directe si Twitch ne répond pas */ }
  return channelSocials(login);
}
const vodMeta = (v, withVideos, socials = []) => {
  const last = v.archives[0], logo = v.logo || v.avatar, nA = v.archives.length, nH = v.highlights.length;
  const games = {}; v.archives.forEach(n => { if (n.game && n.game.displayName) games[n.game.displayName] = (games[n.game.displayName] || 0) + 1; });
  const top = Object.keys(games).sort((a, b) => games[b] - games[a]).slice(0, 3);
  // Stremio peut aplatir les retours à la ligne. Le résumé se lit aussi en texte continu.
  const releaseInfo = [nA && nA + ' rediff' + (nA > 1 ? 's' : ''), nH && nH + ' temps fort' + (nH > 1 ? 's' : '')].filter(Boolean).join(' · ');
  const title = vodTitle(last?.title);
  const date = last ? ago(last.publishedAt) : '';
  const details = last ? [
    date && '📅 ' + date,
    last.lengthSeconds > 0 && '⏱ ' + dur(last.lengthSeconds),
    last.game?.displayName && '🎮 ' + last.game.displayName,
  ].filter(Boolean).join(' · ') : '';
  const summary = last ? ['📼 Dernière rediff' + (title ? ' · ' + title : ''), details].filter(Boolean).join('\n') : '';
  const bio = v.bio.replace(/\s+/g, ' ').trim();
  const separator = summary && bio && !/[.!?…]$/u.test(summary) ? '.' : '';
  const description = [summary + separator, bio].filter(Boolean).join('\n\n') || 'Rediffusions de ' + v.name;
  const m = { id: 'twitchvod:' + v.login, type: 'series', name: v.name, poster: logo, posterShape: 'square', background: v.banner || undefined, ...(logo ? { logo } : {}), description, releaseInfo: releaseInfo || undefined, ...(top.length ? { genres: top } : {}), links: [{ name: 'Voir les rediffs sur Twitch', category: 'Twitch', url: 'https://www.twitch.tv/' + v.login + '/videos?filter=archives&sort=time' }] };
  if (!withVideos) return m;
  const socialLinks = vodSocialLinks(socials);
  m.links.push(...(!socialLinks.length && v.login === 'garryschool' ? vodSocialLinks(GARRYSCHOOL_SOCIALS) : socialLinks));
  // Épisode : titre de la rediff, puis « durée · date · jeu · vues » dans le résumé (les temps forts n'ont pas toujours de jeu)
  const vid = (n, season, i) => ({ id: 'twitchvod:' + v.login + ':' + n.id, title: vodTitle(n.title) || 'Rediffusion', season, episode: i + 1, released: n.publishedAt || new Date(0).toISOString(), thumbnail: n.previewThumbnailURL || undefined, overview: [n.lengthSeconds ? '⏱ ' + dur(n.lengthSeconds) : '', n.publishedAt ? '📅 ' + ago(n.publishedAt) : '', n.game ? '🎮 ' + n.game.displayName : '', n.viewCount ? '👁 ' + fmtN(n.viewCount) : ''].filter(Boolean).join('  ·  ') });
  m.videos = [...v.archives.map((n, i) => vid(n, 1, i)), ...v.highlights.map((n, i) => vid(n, 2, i))];
  return m;
};
async function vodToken(id, cid = GQL_CLIENT_ID, playerType = 'site', oauth = null) {
  const hd = { 'Client-ID': cid, 'Content-Type': 'application/json', 'User-Agent': UA };
  if (oauth) { const tk = tokOf(oauth); hd['Client-ID'] = tk.cid; hd['User-Agent'] = tk.ua; hd.Authorization = 'OAuth ' + tk.raw; hd['X-Device-Id'] = crypto.randomBytes(16).toString('hex'); }
  const r = await fetch(GQL, { method: 'POST', headers: hd, signal: AbortSignal.timeout(10000), body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { isLive: false, login: '', isVod: true, vodID: id, playerType }, query: TOKEN_QUERY }) });
  if (!r.ok) throw new Error('jeton : HTTP ' + r.status);
  const j = await r.json().catch(() => ({})), t = j && j.data && j.data.videoPlaybackAccessToken;
  if (!t || !t.value || !t.signature) throw new Error('jeton refusé' + (j && j.errors && j.errors[0] ? ' (' + String(j.errors[0].message).slice(0, 80) + ')' : ' (rediff supprimée ou réservée aux abonnés ?)'));
  return t;
}
// Plusieurs variantes en parallèle (identifiant client, type de lecteur, adresse usher) : on garde la première qui répond.
const VOD_TRIES = [{ cid: GQL_CLIENT_ID, pt: 'site', path: '/vod/' }, { cid: GQL_CLIENT_ID, pt: 'site', path: '/vod/v2/' }, { cid: GQL_CLIENT_ID, pt: 'embed', path: '/vod/' }, { cid: TV_ID, pt: 'site', path: '/vod/' }, { cid: ANDROID_ID, pt: 'site', path: '/vod/' }];
// ---- Pendant une pub, on essaie le secours Twitch en premier puis les relais. MIDAD=0 pour couper.
const swapCache = new Map(); // chaîne|hauteur|débit → { p: promesse de l'adresse sans pub, exp }
const isCleanMedia = r => isPlayableMedia(r) && liveAdState(r.text) === 'clean';
const liveAdReturn = createLiveAdReturn(fetchPlaylist, isCleanMedia);
const closestVariant = (text, base, live) => {
  const master = cfgLib.filterMaster(absolutize(text, base), live.cfg, true);
  const compatible = variantsOf(master).filter(v => !v.audio && (!live.h || (live.exact ? v.h === live.h : !v.h || v.h <= live.h)) && (!live.codec || v.codec === live.codec || (live.codec === 'avc' && !v.codec)));
  return compatible.sort((a, b) => Math.abs(a.h - live.h) - Math.abs(b.h - live.h) || Math.abs(a.bw - live.bw) - Math.abs(b.bw - live.bw));
};
function requireCompatibleMedia(r, live) {
  requireCleanMedia(r);
  if (live.fmp4 != null && /^#EXT-X-MAP:/m.test(r.text) !== live.fmp4) throw new Error('conteneur incompatible');
}
async function cleanMediaFrom(src, live) {
  const variants = src && isMaster(src.text) ? closestVariant(src.text, src.url, live).slice(0, 3) : [];
  if (!variants.length) throw new Error('qualité compatible absente');
  for (const variant of variants) {
    try { requireCompatibleMedia(await fetchPlaylist(variant.url), live); return { url: variant.url, variant, source: src }; }
    catch (e) { if (variant === variants.at(-1)) throw e; }
  }
}
async function shortPlaybackProbe(p, ms) {
  let timer;
  try { return await Promise.race([p.catch(() => null), new Promise(resolve => { timer = setTimeout(resolve, ms, null); })]); }
  finally { clearTimeout(timer); }
}
async function accountBackup(login, oauth, cfg) {
  const tk = tokOf(oauth);
  const token = await accessToken(login, 'site', tk.cid, { oauth: tk.raw, ua: tk.ua });
  const source = await liveOnce(login, 'site', WEBV2('av1,h265,h264', false)(login), token, true, cfgLib.fastLatency(cfg, FEAT.fast));
  return { ...source, name: 'Secours compte Twitch' };
}
async function findAdFree(live) {
  const login = live.login;
  const select = source => cleanMediaFrom(source, live);
  const high = live.mode === 'swap' && ['hevc', 'av1'].includes(live.codec);
  let selected;
  if (live.mode !== 'proxy') {
    const shadow = preferredBackup(login, select, high, live.cfg);
    selected = high && live.auth && process.env.BACKUP_ADFREE !== '0' ? await shortPlaybackProbe(Promise.any([
      accountBackup(login, live.auth, live.cfg).then(select),
      shadow.then(value => { if (!value) throw new Error('qualité compatible absente'); return value; }),
    ]), SWAP_WAIT_MS) : await shadow;
  }
  selected ||= high ? await shortPlaybackProbe(firstProxy(login, true, select, live.cfg), 1400) : await firstProxy(login, false, select, live.cfg);
  if (!selected && !high) selected = await liveOnce(login, 'site', null, null, false, cfgLib.fastLatency(live.cfg, FEAT.fast)).then(select);
  if (!selected) throw new Error('qualité compatible absente');
  if (selected.source?.name === 'Secours compte Twitch') store.incr('backup|compte');
  store.incr('midad_swap');
  return selected;
}
async function adFreeMedia(live) { // même chaîne et qualité (20 s en cache, un calcul partagé entre lecteurs)
  const account = live.auth ? crypto.createHash('sha256').update(live.auth).digest('hex') : '';
  const key = [live.login, live.mode, live.h, live.bw, live.codec, live.exact, live.fmp4, live.cfg.cap, live.cfg.fps60, live.cfg.latency, FEAT.fast, account].join('|');
  const read = async p => {
    const candidate = await p, r = await fetchPlaylist(candidate.url);
    requireCompatibleMedia(r, live);
    return { ...candidate, r };
  };
  const cached = swapCache.get(key);
  if (cached && cached.exp > Date.now()) {
    if (cached.error) throw cached.error;
    try { return await read(cached.p); } catch { /* on reprend la recherche */ }
    const current = swapCache.get(key);
    if (current && current !== cached && current.exp > Date.now()) return read(current.p);
  }
  const p = findAdFree(live);
  if (swapCache.size > 200) swapCache.clear();
  const entry = { p, exp: Date.now() + 20000 };
  swapCache.set(key, entry);
  try { return await read(p); } catch (e) {
    entry.error = e;
    entry.exp = Date.now() + 6000;
    throw e;
  }
}
// ---- « Sans aucune pub » : on lit la rediffusion (VOD) du live en cours, qui n'a jamais de pub, avec ~30 s de retard (même principe que le mode « Bloqueur de pub (Experimental) » du script Twitch HLS Proxy)
const liveVodCache = new Map(); // chaîne → { id, exp }
async function liveVodId(login) { // identifiant de la rediffusion du live EN COURS (null : pas de rediffusion, ou live pas encore enregistré)
  const c = liveVodCache.get(login);
  if (c && c.exp > Date.now()) return c.id;
  const d = await gqlRaw('query { user(login: "' + login + '") { stream { createdAt archiveVideo { id } } videos(first: 2, type: ARCHIVE, sort: TIME) { edges { node { id createdAt } } } } }');
  const u = d.user, st = u && u.stream, first = u && u.videos && u.videos.edges && u.videos.edges[0] && u.videos.edges[0].node;
  let id = null;
  if (st) {
    if (st.archiveVideo && st.archiveVideo.id) id = String(st.archiveVideo.id);
    else if (first && first.id && Math.abs(Date.parse(first.createdAt) - Date.parse(st.createdAt)) < 600000) id = String(first.id); // la dernière rediffusion commence avec ce live
  }
  if (liveVodCache.size > 200) liveVodCache.clear();
  liveVodCache.set(login, { id, exp: Date.now() + (id ? 120000 : 20000) });
  return id;
}
const VOD_KEEP = Math.max(3, Math.min(8, Number(process.env.VOD_SEGMENTS) || 4)); // morceaux gardés (≈ 10 s chacun) : le lecteur démarre ~3 morceaux avant le bout
const VOD_MARK = '#vodlive'; // marque ajoutée à l'adresse chiffrée d'une qualité : la liste de segments est alors servie comme un direct décalé
function vodLiveWindow(text, keep = VOD_KEEP) { // rediffusion en cours → liste « direct » : on ne garde que les derniers morceaux, sans type VOD ni fin
  const L = text.split(/\r?\n/);
  if (L.some(l => l.startsWith('#EXT-X-ENDLIST'))) return text; // live terminé : la rediffusion entière, telle quelle
  const head = [], groups = []; let cur = [], seq = 0;
  for (const l of L) {
    if (/^#EXT-X-MEDIA-SEQUENCE:/.test(l)) { seq = Number(l.split(':')[1]) || 0; continue; }
    if (/^#EXT-X-PLAYLIST-TYPE:/.test(l)) continue;
    if (!groups.length && !cur.length && l.startsWith('#') && !/^#EXT(INF|-X-BYTERANGE|-X-DISCONTINUITY)/.test(l)) { head.push(l); continue; }
    if (!l && !cur.length) continue;
    cur.push(l);
    if (l && !l.startsWith('#')) { groups.push(cur); cur = []; }
  }
  if (groups.length <= keep) return text.split(/\r?\n/).filter(l => !/^#EXT-X-PLAYLIST-TYPE:/.test(l)).join('\n');
  const drop = groups.length - keep;
  return head.concat('#EXT-X-MEDIA-SEQUENCE:' + (seq + drop), ...groups.slice(drop).flat()).join('\n');
}
// liste principale d'une rediffusion → ses adresses de qualité portent la marque (puis pcMaster les chiffre)
const markVodMaster = text => text.split(/\r?\n/).map(l => /^https?:\/\//.test(l) ? l + VOD_MARK : l).join('\n');
async function vodMaster(id, oauth, liveCfg = null, hevc = !!liveCfg?.hevc) { // hevc : demande aussi les qualités HEVC / AV1 (1440p)
  const errs = [];
  const publicTries = liveCfg ? VOD_TRIES.filter(t => t.cid === GQL_CLIENT_ID && t.pt === 'site') : VOD_TRIES;
  const tries = oauth ? [{ cid: GQL_CLIENT_ID, pt: 'site', path: '/vod/', auth: 1 }, { cid: GQL_CLIENT_ID, pt: 'site', path: '/vod/v2/', auth: 1 }, ...publicTries] : publicTries;
  const one = async (t, i) => {
    try {
      const k = await vodToken(id, t.cid, t.pt, t.auth ? oauth : null);
      const codecs = hevc ? { supported_codecs: 'av1,h265,h264' } : {};
      const url = 'https://usher.ttvnw.net' + t.path + id + '.m3u8?' + new URLSearchParams({ nauth: k.value, nauthsig: k.signature, allow_source: 'true', allow_audio_only: 'true', allow_spectre: 'true', player: 'twitchweb', playlist_include_framerate: 'true', ...codecs, p: String(Math.floor(Math.random() * 1e7)) });
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }), raw = await r.text();
      if (!r.ok || !raw.startsWith('#EXTM3U')) throw new Error('usher : HTTP ' + r.status);
      const text = liveCfg ? cfgLib.filterMaster(absolutize(raw, url), liveCfg, true) : raw;
      if (!variantsOf(text).some(v => !liveCfg || !v.audio)) throw new Error('liste vide');
      return { url, text };
    } catch (e) { errs.push('essai ' + (i + 1) + (t.auth ? ' (compte)' : '') + ' ' + e.message); throw e; }
  };
  if (hevc) {
    const settled = await Promise.allSettled(tries.map(one));
    const available = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
    const height = r => Math.max(0, ...variantsOf(r.text).map(v => v.h));
    if (available.length) return available.sort((a, b) => height(b) - height(a))[0];
  } else {
    try { return await Promise.any(tries.map(one)); } catch { /* pas de liste Usher utilisable */ }
  }
  if (liveCfg) {
    const reasons = [...new Set(errs.map(x => /usher : HTTP \d{3}|liste vide/.exec(x)?.[0] || 'erreur réseau ou jeton refusé'))];
    throw Object.assign(new Error('Rediffusion du live indisponible'), { reason: reasons.join(', ') });
  }
  try { return await vodDirect(id); } catch (e) { errs.push('cdn ' + e.message); }
  throw new Error('Rediffusion indisponible — ' + errs.join(' ; '));
}
async function liveReplay(login, cfg, auth) {
  if (!cfg.vod) return {};
  if (!FEAT.vods || !sealLib.available()) return { replayNote: 'Mode VOD indisponible sur ce serveur' };
  let step = 'recherche de la rediffusion';
  try {
    const id = await liveVodId(login);
    step = 'ouverture de la rediffusion';
    if (!id) return { replayNote: 'Rediffusion du live introuvable' };
    const replay = await vodMaster(id, auth, cfg);
    const best = variantsOf(replay.text).filter(v => !v.audio).sort(byQuality)[0];
    const candidate = await shortPlaybackProbe(cleanMediaFrom(replay, { cfg, h: best.h, bw: best.bw }), 1200);
    if (candidate) return { replay: candidate.variant.url === best.url ? replay : { ...replay, text: singleVariantMaster(replay.text, candidate.url) } };
    return { replayNote: 'Playlist vidéo de la rediffusion indisponible' };
  } catch (e) {
    store.incr('vodlive_repli');
    return { replayNote: 'Lecture de la rediffusion indisponible (' + step + ' : ' + (e.reason || playbackLog.failure(e).result) + ')' };
  }
}
function sourceSettings(cfg, primary) {
  const master = primary?.text ? cfgLib.filterMaster(absolutize(primary.text, primary.url), cfg, true) : '';
  const height = Math.max(0, ...variantsOf(master).filter(v => !v.audio).map(v => v.h));
  return cfgLib.forTier(cfg, height > 1080 ? 'high' : 'hd', height);
}
async function playbackSource(login, profile, auth, fast) {
  const probeHigh = profile.hevc && (!profile.cap || profile.cap > 1080);
  const checked = probeHigh ? await liveStream(login, true, auth, profile, fast).catch(() => null) : null;
  const cfg = sourceSettings(profile, checked);
  const { replay, replayNote } = await liveReplay(login, cfg, auth);
  if (replay) return { cfg, replay, primary: null, alternate: null };
  return { cfg, replayNote, ...await selectLiveSource(login, cfg, auth, checked, fast) };
}
const liveDvr = createDvr((url, options) => fetch(url, { ...options, headers: { 'User-Agent': UA } }));

async function previewSource(login, profile) {
  const light = { ...profile, cap: Math.min(profile.cap || 360, 360), fps60: false, hevc: false };
  const { cfg, primary, alternate } = await playbackSource(login, light, null);
  if (primary?.offline) throw Object.assign(new Error('Cette chaîne est hors ligne.'), { status: 404 });
  const source = alternate || primary;
  const master = cfgLib.filterMaster(absolutize(source.text, source.url), cfg, true);
  const variant = variantsOf(master).filter(v => !v.audio && ['avc', ''].includes(v.codec)).sort(byQuality)[0];
  if (!variant) throw Object.assign(new Error('Cette chaîne ne propose pas de qualité légère compatible avec l’aperçu.'), { status: 422 });
  const live = { login, cfg, mode: cfg.liveAdMode, h: variant.h, bw: variant.bw, codec: variant.codec || 'avc', exact: true };
  return async () => {
    const r = await fetchPlaylist(variant.url);
    if (!r.ok) throw Object.assign(new Error('Le direct est momentanément indisponible.'), { status: 502 });
    if (cfg.relay && process.env.MIDAD !== '0') {
      const state = liveAdState(r.text);
      live.fmp4 = /^#EXT-X-MAP:/m.test(r.text);
      if (state === 'active') return (await adFreeMedia(live).catch(() => null))?.r || r;
      if (state === 'upcoming' && process.env.MIDAD_PRE !== '0') adFreeMedia(live).catch(() => {});
    }
    return r;
  };
}

function sendPreviewSegment(req, res, entry, headers) {
  const { data, type } = entry;
  const length = data.length;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  const baseHeaders = { ...headers, 'Accept-Ranges': 'bytes' };
  if (!range) return send(res, 200, type, req.method === 'HEAD' ? '' : data, { ...baseHeaders, 'Content-Length': length });
  const start = range[1] ? Number(range[1]) : Math.max(0, length - Number(range[2]));
  const end = range[2] && range[1] ? Math.min(length - 1, Number(range[2])) : length - 1;
  if (start > end || start >= length) return send(res, 416, type, '', { ...baseHeaders, 'Content-Range': 'bytes */' + length });
  return send(res, 206, type, req.method === 'HEAD' ? '' : data.subarray(start, end + 1),
    { ...baseHeaders, 'Content-Length': end - start + 1, 'Content-Range': 'bytes ' + start + '-' + end + '/' + length });
}

const DVR_HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
const HLS_TYPE = 'application/vnd.apple.mpegurl; charset=utf-8';
const PLAIN_TYPE = 'text/plain; charset=utf-8';
const dvrPath = (base, login) => base + '/dvr/' + login + '.m3u8';

function dvrSegment(req, res, base, token, file) {
  const entry = liveDvr.segment(base, token, file);
  if (!entry) return send(res, 404, PLAIN_TYPE, 'Ce segment a quitté le tampon de lecture.', DVR_HEADERS);
  return sendPreviewSegment(req, res, entry, DVR_HEADERS);
}

async function dvrPlaylist(req, res, base, login, cfg, features) {
  if (!LOGIN_RE.test(login)) return send(res, 400, PLAIN_TYPE, 'Nom de chaîne invalide.', DVR_HEADERS);
  if (features.maint) return send(res, 503, PLAIN_TYPE, features.maintMsg || 'Addon en maintenance', DVR_HEADERS);
  if (req.method === 'HEAD') return send(res, 200, HLS_TYPE, '', DVR_HEADERS);
  try {
    const playlist = await liveDvr.playlist(base, login, () => previewSource(login, cfg), base + '/dvr/segment');
    return send(res, 200, HLS_TYPE, playlist, DVR_HEADERS);
  } catch (error) {
    return send(res, error.status || 502, PLAIN_TYPE, error.status ? error.message : 'Impossible d’ouvrir ce live pour le moment.', DVR_HEADERS);
  }
}

const livePlayerMarkup = () => rawPage('live-player.html');

function singleVariantMaster(text, url) {
  const lines = text.split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      if (lines[i + 1]?.trim() === url) out.push(lines[i], lines[i + 1]);
      i++;
    } else if (!lines[i].startsWith('#EXT-X-I-FRAME-STREAM-INF:')) out.push(lines[i]);
  }
  return out.join('\n');
}
function startVariant(master, req, cfg) {
  const query = new URL(req.url, 'http://x').searchParams;
  const height = Number(query.get('h')) > 0 ? Number(query.get('h')) : 0;
  const fps = Number(query.get('fps')) || 0, codec = query.get('codec');
  const variant = variantsOf(master).filter(v => !v.audio && (!height || v.h <= height)).sort((a, b) =>
    b.h - a.h || Number(b.codec === codec) - Number(a.codec === codec) || (fps ? Math.abs(a.fps - fps) - Math.abs(b.fps - fps) : 0) || byQuality(a, b))[0];
  return { variant, fixed: !!height || (cfg.latency !== 'stable' && req.headers?.['user-agent'] === jellyfin.FAST_USER_AGENT) };
}
async function prepareLiveMaster(login, req, profile, selection, auth, master) {
  const { cfg, replay, primary } = selection;
  const { variant, fixed } = startVariant(master, req, cfg);
  if (!variant) return { master: '', cfg };
  const initial = { cfg, master: fixed ? singleVariantMaster(master, variant.url) : master };
  if (replay || cfg.liveAdMode !== 'swap' || process.env.MIDAD === '0' || variant.h <= 1080 || !['hevc', 'av1'].includes(variant.codec)) return initial;
  const media = await shortPlaybackProbe(fetchPlaylist(variant.url), 1000);
  if (!media || !media.ok) return initial;
  const ad = liveAdState(media.text);
  if (ad === 'clean' || (ad === 'upcoming' && process.env.MIDAD_PRE !== '0')) return initial;

  const hd = cfgLib.forTier(profile, 'hd');
  const target = { login, cfg: hd, mode: hd.liveAdMode, h: hd.cap || 1080, bw: variant.bw, codec: 'avc' };
  const directHd = shortPlaybackProbe(cleanMediaFrom(primary, target), 1100);
  const high = { login, cfg, mode: cfg.liveAdMode, auth, h: variant.h, bw: variant.bw, codec: variant.codec, exact: true, fmp4: /^#EXT-X-MAP:/m.test(media.text) };
  const same = await shortPlaybackProbe(adFreeMedia(high), 3900);
  if (same) return { master: singleVariantMaster(absolutize(same.source.text, same.source.url), same.url), cfg, startupNote: 'Secours compatible sélectionné au démarrage', startupSource: same.source };

  const fallback = await directHd || (hd.relay ? await shortPlaybackProbe(adFreeMedia(target), 1500) : null);
  if (!fallback) return { ...initial, startupNote: 'Aucun secours compatible au démarrage' };
  return { master: singleVariantMaster(absolutize(fallback.source.text, fallback.source.url), fallback.url), cfg: hd, startupNote: 'Repli ' + fallback.variant.h + 'p H.264 au démarrage', startupSource: fallback.source };
}
function logPlaybackSource(request, req, { cfg, primary, alternate, replay, replayNote, startupNote, startupSource }, variants, transport, status, result) {
  if (!request) return;
  const source = replay || startupSource || alternate || primary;
  playbackLog.write(request.trace, {
    stage: request.stage, level: status >= 500 ? 'error' : status >= 400 || replayNote || /^Aucun secours/.test(startupNote || '') ? 'warn' : 'info', status, result,
    ms: Date.now() - request.start, player: playbackLog.player(req), cap: cfg.cap || undefined, mode: cfg.adMode,
    source: replay ? 'Rediffusion du live' : source?.name ? (/^Secours /.test(source.name) ? 'Secours Twitch' : 'Proxy') : 'Twitch direct',
    note: [replayNote, startupNote].filter(Boolean).join(' · ') || undefined,
    host: playbackLog.host(source?.url), transport, hevc: cfg.hevc,
    variants: variants.filter(v => !v.audio).slice(0, 12).map(v => ({ height: v.h, fps: v.fps || undefined, codec: v.codec || undefined, bw: v.bw || undefined })),
  });
}
// Lecture directe sur le CDN de Twitch (méthode « TwitchNoSub ») : les rediffs, même réservées aux abonnés, sont servies par CloudFront à une adresse
// déduite de l'aperçu de la vidéo (…/<dossier>/storyboards/…). Utilisé quand usher refuse (403).
const CDN_Q = [['chunked', '1920x1080', 60, 8000000], ['1440p60', '2560x1440', 60, 6000000], ['1080p60', '1920x1080', 60, 5000000], ['720p60', '1280x720', 60, 3400000], ['480p30', '854x480', 30, 1400000], ['360p30', '640x360', 30, 750000], ['160p30', '284x160', 30, 300000]];
async function vodDirect(id) {
  const d = await gqlRaw('query { video(id: "' + id + '") { broadcastType createdAt seekPreviewsURL owner { login } } }'), v = d.video;
  if (!v || !v.seekPreviewsURL) throw new Error('adresse introuvable');
  const u0 = new URL(v.seekPreviewsURL), parts = u0.pathname.split('/'), k = parts.findIndex(x => x.includes('storyboards'));
  if (k < 1) throw new Error('adresse inattendue');
  const host = u0.host, special = parts[k - 1], type = String(v.broadcastType || '').toLowerCase(), old = (Date.now() - new Date(v.createdAt).getTime()) / 864e5 > 7;
  const urlOf = q => type === 'highlight' ? 'https://' + host + '/' + special + '/' + q + '/highlight-' + id + '.m3u8'
    : type === 'upload' && old ? 'https://' + host + '/' + (v.owner && v.owner.login) + '/' + id + '/' + special + '/' + q + '/index-dvr.m3u8'
      : 'https://' + host + '/' + special + '/' + q + '/index-dvr.m3u8';
  const ok = await Promise.all(CDN_Q.map(async q => { try { const u = urlOf(q[0]), r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(6000) }); if (!r.ok) throw new Error('HTTP ' + r.status); const t = await r.text(); if (!t.startsWith('#EXTM3U')) throw new Error('liste invalide'); return { q, u }; } catch { return null; } }));
  let have = ok.filter(Boolean);
  if (have.some(o => /^(1080|1440)p60$/.test(o.q[0]))) have = have.filter(o => o.q[0] !== 'chunked'); // évite un doublon avec la source
  if (!have.length) throw new Error('aucune qualité accessible (rediff supprimée ?)');
  // « chunked » = qualité source : on ne la garde que si la 1080p60 n'existe pas déjà en doublon ; 1440p60 / 1080p60 explicites passent avant
  const text = '#EXTM3U\n' + have.map(o => '#EXT-X-STREAM-INF:BANDWIDTH=' + o.q[3] + ',RESOLUTION=' + o.q[1] + ',FRAME-RATE=' + o.q[2] + '.000\n' + o.u).join('\n') + '\n';
  return { url: have[0].u, text, direct: true };
}

// ---- Sons coupés (DMCA) des rediffs : Twitch remplace des morceaux « N.ts » par « N-muted.ts » ; l'original reste souvent en ligne sous « N-unmuted.ts » (ou « N.ts »).
// Méthode de Twitch Guard 1.15 : 3 repères par plage muette, vote à la majorité (≥ 2 sur 3), sinon la plage reste muette. VOD_AUDIO=0 pour couper.
const mutedCache = new Map(); // 1er morceau de la plage → { mode, exp }
async function segOk(u) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(4000) });
    if (r.body) r.body.cancel().catch(() => {});
    if (r.status !== 200 && r.status !== 206) return false;
    const cr = /\/(\d+)$/.exec(r.headers.get('content-range') || ''), len = cr ? Number(cr[1]) : Number(r.headers.get('content-length') || 0);
    return !len || len > 512;
  } catch { return false; }
}
async function recoverMuted(text) {
  if (process.env.VOD_AUDIO === '0') return text;
  const L = text.split(/\r?\n/), re = /^(https?:\/\/.*?\/)(\d+)-muted\.([a-z0-9]+)((?:\?.*)?)$/i, segs = [];
  let total = 0;
  L.forEach((l, i) => { if (l && !l.startsWith('#')) { total++; const m = re.exec(l); if (m) segs.push({ i, m, n: Number(m[2]) }); } });
  if (!segs.length || segs.length > total * 0.5) return text; // liste presque entièrement muette (rediff réservée aux abonnés) : on n'y touche pas
  const ranges = [];
  for (const g of segs) { const last = ranges[ranges.length - 1]; if (last && last.at(-1).m[1] === g.m[1] && last.at(-1).n + 1 === g.n) last.push(g); else ranges.push([g]); }
  const url = (g, mode) => g.m[1] + g.m[2] + (mode === 'unmuted' ? '-unmuted' : '') + '.' + g.m[3] + g.m[4], deadline = Date.now() + 8000;
  const decide = async rg => {
    const key = L[rg[0].i], c = mutedCache.get(key);
    if (c && c.exp > Date.now()) return c.mode;
    if (Date.now() > deadline) return 'muted';
    const reps = [...new Set([0, Math.floor((rg.length - 1) / 2), rg.length - 1])].map(k => rg[k]);
    const modes = await Promise.all(reps.map(async g => (await segOk(url(g, 'unmuted'))) ? 'unmuted' : (await segOk(url(g, 'plain'))) ? 'plain' : 'muted'));
    const need = Math.floor((modes.length + 1) / 2), un = modes.filter(x => x === 'unmuted').length, pl = modes.filter(x => x === 'plain').length;
    const mode = un >= need ? 'unmuted' : pl >= need ? 'plain' : un + pl >= need ? (un >= pl ? 'unmuted' : 'plain') : 'muted';
    if (mutedCache.size > 2000) mutedCache.clear();
    mutedCache.set(key, { mode, exp: Date.now() + 3600000 });
    return mode;
  };
  const todo = ranges.slice(0, 40), results = new Array(todo.length);
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => { while (next < todo.length) { const k = next++; results[k] = await decide(todo[k]); } }));
  let n = 0;
  todo.forEach((rg, k) => { if (results[k] === 'muted') return; n++; for (const g of rg) L[g.i] = url(g, results[k]); });
  if (n) store.incr('vod_audio', n);
  return L.join('\n');
}

// ---- Chat des rediffs : « sous-titres » WebVTT faits des commentaires officiels de la rediffusion (même source que Twitch Guard : VideoCommentsByOffsetOrCursor). VOD_CHAT=0 pour couper.
const COMMENTS_HASH = 'b70a3591ff0f4e0313d126c6a1502d79a1c02baebb288227c582044aa76adf6a';
const COMMENT_NODE = 'id contentOffsetSeconds commenter { login displayName } message { fragments { text } }';
async function commentsPage(id, cursor, offset) {
  const call = body => fetch(GQL, { method: 'POST', headers: { 'Client-ID': GQL_CLIENT_ID, 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }).then(r => r.json()).catch(() => ({}));
  const j = await call({ operationName: 'VideoCommentsByOffsetOrCursor', variables: cursor ? { videoID: id, cursor } : { videoID: id, contentOffsetSeconds: offset }, extensions: { persistedQuery: { version: 1, sha256Hash: COMMENTS_HASH } } });
  let c = j && j.data && j.data.video && j.data.video.comments;
  if (!c) { // requête enregistrée refusée : même demande en clair (par décalage)
    const j2 = await call({ query: 'query($id:ID!,$o:Int){video(id:$id){comments(contentOffsetSeconds:$o){edges{cursor node{' + COMMENT_NODE + '}}pageInfo{hasNextPage}}}}', variables: { id, o: offset || 0 } });
    c = j2 && j2.data && j2.data.video && j2.data.video.comments;
  }
  return c && Array.isArray(c.edges) ? c : null;
}
const chatCache = new Map(); // rediff → { v: texte WebVTT, exp }
const vttTime = x => { x = Math.max(0, x); return String(Math.floor(x / 3600)).padStart(2, '0') + ':' + String(Math.floor(x % 3600 / 60)).padStart(2, '0') + ':' + (x % 60).toFixed(3).padStart(6, '0'); };
async function vodChat(id) {
  const c = chatCache.get(id);
  if (c && c.exp > Date.now()) return c.v;
  const d = await gqlRaw('query { video(id: "' + id + '") { lengthSeconds } }'), len = Math.max(60, Number(d.video && d.video.lengthSeconds) || 3600);
  const parts = Math.min(10, Math.max(1, Math.ceil(len / 1800))), step = len / parts, deadline = Date.now() + 20000, seen = new Map();
  await Promise.all(Array.from({ length: parts }, async (_, k) => { // la rediff est découpée en tranches lues en parallèle (chacune suit les pages de commentaires jusqu'à la tranche suivante)
    const from = Math.floor(k * step), to = k === parts - 1 ? Infinity : Math.floor((k + 1) * step);
    let cursor = null;
    for (let n = 0; n < 60 && Date.now() < deadline && seen.size < 30000; n++) {
      const pg = await commentsPage(id, cursor, from);
      if (!pg || !pg.edges.length) break;
      let stop = false;
      for (const e of pg.edges) { const nd = e && e.node; if (!nd) continue; if (nd.contentOffsetSeconds >= to) { stop = true; break; } seen.set(nd.id, nd); }
      const nx = pg.pageInfo && pg.pageInfo.hasNextPage ? pg.edges[pg.edges.length - 1].cursor : null;
      if (stop || !nx) break;
      cursor = nx;
    }
  }));
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/-->/g, '–>');
  const cues = [...seen.values()].sort((a, b) => a.contentOffsetSeconds - b.contentOffsetSeconds).map(nd => {
    const who = nd.commenter ? nd.commenter.displayName || nd.commenter.login : '?', txt = ((nd.message && nd.message.fragments) || []).map(f => f.text).join('').replace(/\s+/g, ' ').trim();
    return txt ? vttTime(nd.contentOffsetSeconds) + ' --> ' + vttTime(nd.contentOffsetSeconds + 8) + '\n' + esc(who + ' : ' + clip(txt, 140)) : '';
  }).filter(Boolean);
  const v = 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
  if (chatCache.size > 30) chatCache.clear();
  chatCache.set(id, { v, exp: Date.now() + (cues.length ? 1800000 : 120000) });
  store.incr('vod_chat');
  return v;
}

/* ------------------------------------------------------------------ addon */
const MANIFEST = {
  id: 'community.twitch.lives', version: require('./package.json').version, name: 'TwitchIO', description: 'Lives Twitch dans Stremio',
  resources: ['catalog', 'meta', 'stream', 'subtitles'], types: ['tv', 'series'], idPrefixes: ['twitch:', 'twitchvod:'],
  behaviorHints: { configurable: true, configurationRequired: false },
  catalogs: [{ type: 'tv', id: 'twitch-top', name: 'TwitchIO · Lives par jeu', extra: [{ name: 'genre', isRequired: false, options: GAMES }] }, { type: 'tv', id: 'twitch-fr', name: 'TwitchIO · Lives en français', extra: [{ name: 'genre', isRequired: false, options: GAMES }] }, { type: 'tv', id: 'twitch-find', name: 'TwitchIO · Lives', extra: [{ name: 'search', isRequired: true }] }],
};

async function probe(login) { // diagnostic d'une chaîne pour le dashboard
  if (!LOGIN_RE.test(login)) return { erreur: 'nom de chaîne invalide' };
  const out = { chaine: login }, t0 = Date.now();
  try {
    const s = await liveStream(login);
    out.twitch = s.offline ? 'hors ligne' : 'en direct';
    if (!s.offline) out.qualites = s.qualities;
    out.twitch_ms = Date.now() - t0;
    const b = await bestProxy(login);
    out.relais = b ? { nom: b.name, ms: b.ms } : 'aucun relais ne répond (repli sur le flux officiel)';
  } catch (e) { out.erreur = e.message; }
  return out;
}

// Le relais ne transmet pas toujours la demande HEVC/AV1 : les qualités plus hautes que les siennes (ex. 1440p) viennent alors du flux officiel.
function mergedMaster(b, live, cfg) {
  const text = absolutize(b.text, b.url);
  if (!cfg.hevc || !live || !live.text) return text;
  const maxH = Math.max(0, ...variantsOf(text).filter(v => !v.audio).map(v => v.h));
  const L = live.text.split(/\r?\n/), extra = [];
  for (let i = 0; i < L.length; i++) if (L[i].startsWith('#EXT-X-STREAM-INF') && /^https?:\/\//.test(L[i + 1] || '')) { const h = Number((L[i].match(/RESOLUTION=\d+x(\d+)/) || [])[1] || 0); if (h > maxH) extra.push(L[i], L[i + 1]); }
  if (!extra.length) return text;
  const lines = text.split(/\r?\n/), k = lines.findIndex(l => l.startsWith('#EXT-X-STREAM-INF'));
  lines.splice(k < 0 ? lines.length : k, 0, ...extra);
  return lines.join('\n');
}
const byQuality = (a, b) => (b.h - a.h) || (b.fps - a.fps);

// compte Twitch du propriétaire, lié depuis le dashboard (chiffré, stocké dans data.json) ou variable TWITCH_AUTH_TOKEN
let acctCache = { v: null, exp: 0 };
async function ownerToken() {
  if (acctCache.exp > Date.now()) return acctCache.v;
  let v = null;
  try { const sealed = await store.getKey('acct'); v = sealed ? sealLib.open(sealed) : null; } catch { /* base indisponible */ }
  if (!v && process.env.TWITCH_AUTH_TOKEN) v = process.env.TWITCH_AUTH_TOKEN.trim().replace(/^oauth:?\s*/i, '');
  acctCache = { v, exp: Date.now() + 60000 };
  return v;
}
const account = {
  async status(channel) {
    const tok = await ownerToken(), src = tok ? ((await store.getKey('acct').catch(() => null)) ? 'dashboard' : 'variable TWITCH_AUTH_TOKEN') : null;
    const out = { lie: !!tok, source: src, stockage: store.persistent, chiffrement: sealLib.available() };
    if (!tok) return out;
    const tk = tokOf(tok); // jeton « par code » (ac:/tv:) : il ne marche qu'avec l'identifiant et l'agent de son application
    out.methode = /^(ac|tv):/.test(tok) ? 'connexion par code' : 'cookie auth-token';
    try {
      const v = await fetch(ID_URL + '/oauth2/validate', { headers: { Authorization: 'OAuth ' + tk.raw, 'User-Agent': tk.ua }, signal: AbortSignal.timeout(8000) });
      if (v.status === 401) { out.erreur = 'Twitch refuse ce jeton (expiré ou révoqué) : relie ton compte.'; return out; }
      const j = await v.json(); out.login = j.login; out.user_id = j.user_id;
      if (j.expires_in) out.expire_jours = Math.floor(j.expires_in / 86400);
      if (channel && LOGIN_RE.test(channel)) { const t = await accessToken(channel, 'site', tk.cid, { oauth: tk.raw, ua: tk.ua }); const info = JSON.parse(t.value); out.resolution_max = info.maximum_resolution || '?'; out.connecte = !!info.user_id; }
    } catch (e) { out.erreur = e.message; }
    return out;
  },
  async link(token) {
    if (!sealLib.available()) return { ok: false, error: 'Ajoute la variable SECRET (ou ADMIN_PASSWORD) dans le fichier .env, puis redémarre l\'addon.' };
    const tok = String(token || '').trim().replace(/^oauth:?\s*/i, '');
    if (!/^[A-Za-z0-9]{20,64}$/.test(tok)) return { ok: false, error: 'Jeton non reconnu : colle la valeur du cookie auth-token, sans guillemets.' };
    const r = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + tok, 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) return { ok: false, error: 'Twitch refuse ce jeton (expiré ou incorrect). Reconnecte-toi sur twitch.tv et recopie-le.' };
    if (!r.ok) return { ok: false, error: 'Twitch ne répond pas (HTTP ' + r.status + ')' };
    await store.setKey('acct', sealLib.seal(tok)); acctCache = { v: null, exp: 0 };
    const j = await r.json(); return { ok: true, login: j.login };
  },
  deviceStart(req) { return deviceStart(req); },
  async devicePoll(req) { // même flux que /config, mais le jeton est stocké (chiffré) pour les essais de l'administrateur au lieu d'être renvoyé
    const r = await devicePoll(req);
    if (r.ok && r.sealed) { await store.setKey('acct', r.sealed); acctCache = { v: null, exp: 0 }; return { ok: true, login: r.login }; }
    return r;
  },
  async sealed() { const t = await ownerToken(); return t && sealLib.available() ? sealLib.seal(t) : null; },
  async unlink() { await store.delKey('acct'); acctCache = { v: null, exp: 0 }; return { ok: true }; },
};
const pageCache = {};
const rawPage = name => pageCache[name] ||= fs.readFileSync(path.join(__dirname, 'lib', 'pages', name), 'utf8');
const alertsPageRevision = crypto.createHash('sha256').update(rawPage('alerte.html')).update(rawPage('alerte.js')).digest('hex').slice(0, 16);
const page = rawPage;
const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const accentCss = hex => { const rgb = [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)), dark = rgb.map(x => Math.round(x * .72).toString(16).padStart(2, '0')).join(''); return ':root{--a:' + hex + ';--ah:#' + dark + ';--as:rgba(' + rgb.join(',') + ',.15)}'; };
const DISCORD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>';
const discordInvite = s => s.dcOn && siteLib.DISCORD_RE.test(s.dcUrl) ? s.dcUrl : '';
const discordCard = s => discordInvite(s) ? '<a class="dc" href="' + escH(s.dcUrl) + '" target="_blank" rel="noopener noreferrer"><span class="dci">' + DISCORD_ICON + '</span><span class="dct"><b>' + escH(s.dcTitle) + '</b>' + (s.dcText ? '<small>' + escH(s.dcText) + '</small>' : '') + '</span><span class="dcg"><span>Rejoindre</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span></a>' : '';
async function configPage() { // page /config : nom, logo, couleur et textes viennent des réglages du site (dashboard)
  const s = await siteLib.load(), pub = { name: s.name, color: s.color, title: s.title, text: s.text, ann: siteLib.annOf(s), open: s.open, needCode: !!s.code, def: s.def, adModes: cfgLib.AD_MODES, adGroups: cfgLib.AD_GROUPS, defaultModes: cfgLib.DEFAULT_MODES, v: s.logoV, fmts: fmtLib.samples(), segWorker: segWorkerOk(), segAddon: segAddonOk() };
  const credit = s.credit ? escH(s.credit) : 'Créé par <b>Wallace</b>', legal = s.credit ? '' : '<p class="legal">' + escH(s.legal) + '</p>';
  pub.esport = esport.config();
  return esport.pages.config(rawPage('config.html')).replace('/*{{ANNCSS}}*/', () => rawPage('ann.css')).replace('/*{{ANNJS}}*/', () => rawPage('ann.js')).replace(/\{\{NAME\}\}/g, () => escH(s.name)).replace(/\{\{COLOR\}\}/g, () => s.color).replace('{{ACCENT}}', () => accentCss(s.color)).replace('{{CREDIT}}', () => credit).replace('{{LEGAL}}', () => legal).replace('{{DISCORD}}', () => discordCard(s)).replace(/\{\{V\}\}/g, () => String(s.logoV)).replace('{{VERSION}}', () => require('./package.json').version).replace('{{SITE}}', () => JSON.stringify(pub).replace(/</g, '\\u003c'));
}
const asset = name => pageCache['a:' + name] ||= fs.readFileSync(path.join(__dirname, 'lib', 'assets', name));
const alertsAccountRevision = crypto.createHash('sha256')
  .update(rawPage('alerte-compte.html')).update(rawPage('alerte-compte.js')).update(asset('alerte-compte.webp')).update(asset('esport-compte.webp'))
  .digest('hex').slice(0, 16);
const summary = c => [c.cap ? 'max ' + c.cap + 'p' : 'qualité max', c.fps60 ? '60 i/s' : '30 i/s', cfgLib.AD_MODES[c.modes.hd].label, c.hevc && (!c.cap || c.cap > 1080) ? cfgLib.AD_MODES[c.modes.high].label : '', c.fixed + ' fixes', c.hevc ? 'HEVC / AV1' : '', c.tok ? 'compte lié' : '', c.audio ? 'audio' : '', c.seg && c.seg !== 'auto' ? 'segments ' + c.seg : '', c.fmt && c.fmt !== fmtLib.DEFAULT ? 'affichage ' + c.fmt : ''].filter(Boolean).join(' · ');
const readBody = (req, max = 8000) => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > max) req.destroy(); }); req.on('end', () => r(b)); req.on('error', () => r(b)); });
const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
const hits = new Map(); // limite : 40 signalements / test par minute et par adresse
const tooMany = req => { const ip = store.ipOf(req), n = (hits.get(ip) || 0) + 1; hits.set(ip, n); if (hits.size > 500) hits.clear(); setTimeout(() => hits.delete(ip), 60000).unref?.(); return n > 40; };

// lie le compte Twitch d'une personne : vérifie le jeton, le chiffre, renvoie la version chiffrée (qui ira dans SON lien ; rien n'est stocké)
// connexion par code (twitch.tv/activate) : la personne autorise sur Twitch, aucun cookie à copier. Le jeton est chiffré et renvoyé, rien n'est stocké.
const DEVICES = new Map(); // sid -> { dc, exp }
const dcHeaders = ua => ({ 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': ua });
async function deviceStart(req) {
  if (tooMany(req)) return { ok: false, error: 'trop de demandes, réessaie dans une minute' };
  if (!sealLib.available()) return { ok: false, error: 'Chiffrement non configuré : l\'administrateur doit ajouter la variable SECRET.' };
  const errs = [];
  // on essaie chaque application Twitch connue jusqu'à ce que l'une accepte la demande (Twitch en refuse parfois une : « invalid client »)
  for (const c of DC_CLIENTS) {
    try {
      const r = await fetch(ID_URL + '/oauth2/device', { method: 'POST', headers: dcHeaders(c.ua), body: new URLSearchParams({ client_id: c.id, scopes: '' }), signal: AbortSignal.timeout(10000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.device_code || !j.user_code) { errs.push(c.k + ' : ' + (j.message || j.error || 'HTTP ' + r.status)); continue; }
      for (const [k, v] of DEVICES) if (v.exp < Date.now()) DEVICES.delete(k);
      if (DEVICES.size > 300) DEVICES.clear();
      const sid = crypto.randomBytes(12).toString('base64url'), ttl = Math.min(Number(j.expires_in) || 1800, 1800);
      DEVICES.set(sid, { dc: j.device_code, exp: Date.now() + ttl * 1000, c });
      // lien direct avec le code déjà rempli (twitch.tv/activate?device-code=…) : plus rien à recopier
      const vuri = /^https:\/\/(www\.)?twitch\.tv\//.test(j.verification_uri || '') ? String(j.verification_uri).split('?')[0] : 'https://www.twitch.tv/activate';
      return { ok: true, sid, user_code: String(j.user_code), url: vuri + '?device-code=' + encodeURIComponent(String(j.user_code)), interval: Math.max(3, Number(j.interval) || 5), expires_in: ttl };
    } catch (e) { errs.push(c.k + ' : ' + e.message); }
  }
  return { ok: false, error: 'Twitch refuse la demande de code (' + errs.join(' ; ') + '). Utilise la méthode avancée.' };
}
async function devicePoll(req) {
  if (tooMany(req)) return { ok: false, error: 'trop de demandes, réessaie dans une minute' };
  let b = {}; try { b = JSON.parse(await readBody(req)); } catch { return { ok: false, error: 'requête invalide' }; }
  const d = DEVICES.get(String(b.sid || ''));
  if (!d || d.exp < Date.now()) return { ok: false, expired: true, error: 'Le code a expiré : recommence.' };
  try {
    const r = await fetch(ID_URL + '/oauth2/token', { method: 'POST', headers: dcHeaders(d.c.ua), body: new URLSearchParams({ client_id: d.c.id, scopes: '', device_code: d.dc, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }), signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      const m = String(j.message || j.error || '');
      if (/pending|slow_down/i.test(m)) return { ok: true, pending: true };
      DEVICES.delete(String(b.sid));
      return { ok: false, expired: true, error: /denied/i.test(m) ? 'Autorisation refusée sur Twitch.' : 'Le code a expiré ou n\'est plus valable : recommence.' };
    }
    const tok = String(j.access_token);
    DEVICES.delete(String(b.sid));
    const v = await fetch(ID_URL + '/oauth2/validate', { headers: { Authorization: 'OAuth ' + tok, 'User-Agent': d.c.ua }, signal: AbortSignal.timeout(8000) });
    const vj = v.ok ? await v.json().catch(() => ({})) : {};
    return { ok: true, sealed: sealLib.seal(d.c.k + ':' + tok), login: vj.login || '' };
  } catch (e) { return { ok: false, error: e.message }; }
}

async function sealToken(req) {
  if (tooMany(req)) return { ok: false, error: 'trop de demandes, réessaie dans une minute' };
  if (!sealLib.available()) return { ok: false, error: 'Chiffrement non configuré : l\'administrateur doit ajouter la variable SECRET.' };
  let b = {}; try { b = JSON.parse(await readBody(req)); } catch { return { ok: false, error: 'requête invalide' }; }
  const tok = String(b.token || '').trim().replace(/^oauth:?\s*/i, '');
  if (!/^[A-Za-z0-9]{20,64}$/.test(tok)) return { ok: false, error: 'Jeton non reconnu : colle la valeur du cookie auth-token, sans guillemets.' };
  try {
    const r = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + tok, 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) return { ok: false, error: 'Twitch refuse ce jeton (expiré ou incorrect). Reconnecte-toi sur twitch.tv et recopie-le.' };
    if (!r.ok) return { ok: false, error: 'Twitch ne répond pas (HTTP ' + r.status + ')' };
    const j = await r.json();
    return { ok: true, sealed: sealLib.seal(tok), login: j.login || '' };
  } catch (e) { return { ok: false, error: e.message }; }
}

// signalement envoyé par le lecteur de test (blocage, erreur…) ou à la main : il apparaît dans le journal
async function report(req, dev) {
  if (tooMany(req)) return { ok: false, error: 'trop de demandes' };
  let b = {}; try { b = JSON.parse(await readBody(req)); } catch { return { ok: false, error: 'requête invalide' }; }
  const u = cfgLib.cleanPseudo(b.pseudo), ch = text(b.ch, 25).toLowerCase(), type = ['blocage', 'erreur', 'fatal', 'lenteur', 'note', 'info'].includes(b.type) ? b.type : 'note';
  const lvl = type === 'info' ? 'INFO' : type === 'fatal' || type === 'erreur' ? 'ERROR' : 'WARN';
  const row = { k: 'incident', lvl, u: u || undefined, ch: ch || undefined, type, detail: text(b.detail, 300), appareil: text(b.device, 24) || undefined, source: text(b.source, 12) || 'navigateur', dev };
  if (b.stats && typeof b.stats === 'object') for (const k of ['arrets', 'arret_ms', 'images_perdues', 'qualite', 'tampon_s', 'debit_kbps']) if (b.stats[k] !== undefined) row[k] = text(b.stats[k], 20);
  if (type !== 'info') { store.incr('incident'); store.incr('d:' + store.day() + ':incident'); store.user(u, { incident: true }); }
  store.log(row);
  return { ok: true };
}

// vérification côté serveur : la liste de lecture avance-t-elle ? les segments se téléchargent-ils assez vite ? des pubs ?
async function checkStream(login, c, u, dev, auth) {
  if (!LOGIN_RE.test(login)) return { verdict: 'erreur', erreur: 'nom de chaîne invalide' };
  const out = { chaine: login, verdict: 'ok', etapes: [], pseudo: u || undefined }, t0 = Date.now();
  let tl = t0; // durée propre à chaque étape (et non cumulée depuis le début)
  const step = (nom, ok, detail) => { const n = Date.now(); out.etapes.push({ nom, ok, detail, ms: n - tl }); tl = n; };
  const finish = (verdict, resume, extra = {}) => {
    out.verdict = verdict; out.resume = resume;
    const lvl = verdict === 'ok' ? 'INFO' : verdict === 'lent' || verdict === 'hors ligne' ? 'WARN' : 'ERROR';
    if (verdict !== 'ok' && verdict !== 'hors ligne') { store.incr('incident'); store.incr('d:' + store.day() + ':incident'); store.user(u, { incident: true }); }
    store.log({ k: 'test', lvl, u: u || undefined, ch: login, verdict, resume, ...extra, appareil: c.device || undefined, dev });
    return out;
  };
  let live;
  try { live = await liveStream(login, c.hevc, auth, c); } catch (e) { step('Twitch', false, e.message); return finish('erreur', 'Twitch ne répond pas : ' + e.message); }
  if (live.offline) { step('Twitch', true, 'chaîne hors ligne'); return finish('hors ligne', 'La chaîne n\'est pas en direct, rien à tester.'); }
  c = sourceSettings(c, live);
  step('Twitch', true, live.variants.length + ' qualités');
  if (auth) step('Compte Twitch', !!(live.compte && live.compte.connecte), live.compte && live.compte.connecte ? 'lié · qualité maximale accordée : ' + live.compte.resolution : 'jeton refusé ou expiré : relie ton compte');
  else if (c.hevc) step('Compte Twitch', false, 'aucun compte lié : lie ton compte sur /config pour obtenir le 1440p');
  const { replay } = await liveReplay(login, c, auth);
  const b = replay ? { ...replay, name: 'Rediffusion du live' }
    : c.liveAdMode === 'proxy' ? await bestProxy(login, false, c) : c.relay ? await liveAlternative(login, c, live) : null;
  if (b && !replay) step('Source', true, b.name + ' (' + b.ms + ' ms)');
  else step('Source', true, b?.name || 'Flux Twitch');
  step('Qualités (officiel)', true, live.variants.filter(v => !v.audio).sort(byQuality).map(v => v.name).join(', ') || 'aucune');
  if (live.essais) step('Essais 1440p', live.essais.some(x => /^(14|21|28|43)\d\dp$/.test(x)), 'meilleure demande : n°' + (live.essai || '–') + ' · ' + live.essais.map((x, i) => (i + 1) + '=' + x).join(', '));
  if (b) step('Qualités (secours)', true, variantsOf(absolutize(b.text, b.url)).filter(v => !v.audio).sort(byQuality).map(v => v.name).join(', '));
  let mtxt;
  try { mtxt = replay?.text || (b ? mergedMaster(b, live, c) : await fetch(live.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }).then(r => r.text())); } catch (e) { step('Liste principale', false, e.message); return finish('bloque', 'Impossible de lire la liste de lecture : ' + e.message); }
  const vars = variantsOf(cfgLib.filterMaster(mtxt, c)).filter(v => !v.audio).sort(byQuality);
  const v = vars[0];
  if (!v) { step('Qualité', false, 'aucune qualité disponible avec tes réglages'); return finish('erreur', 'Aucune qualité ne correspond à ton plafond.'); }
  step('Qualité testée', true, v.name);
  const seqs = [], polls = [], times = [], sleep = ms => new Promise(r => setTimeout(r, ms));
  let last = null, lastSegs = [], ads = false, host = '', target = 0, disc = 0, regress = false;
  const rd = async () => {
    const t = Date.now();
    const r = await fetch(v.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) });
    const txt = await r.text();
    if (!r.ok) throw new Error('liste HTTP ' + r.status);
    const seq = Number((txt.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0), L = txt.split(/\r?\n/), segs = [];
    for (let i = 0; i < L.length; i++) if (L[i].startsWith('#EXTINF:') && /^https?:\/\//.test(L[i + 1] || '')) segs.push({ dur: parseFloat(L[i].slice(8)) || 2, url: L[i + 1].trim() });
    if (/stitched|X-TV-TWITCH-AD|SCTE35|CUE-OUT/i.test(txt)) ads = true;
    target = Number((txt.match(/#EXT-X-TARGETDURATION:(\d+)/) || [])[1] || target || 0);
    if (/#EXT-X-DISCONTINUITY/.test(txt)) disc++;
    const end = seq + segs.length;
    if (seqs.length && end < seqs[seqs.length - 1]) regress = true; // la liste « recule » : bascule de serveur côté Twitch
    seqs.push(end); polls.push(Date.now() - t); times.push(Date.now());
    if (segs.length) { lastSegs = segs; last = segs[segs.length - 1]; }
    if (last) host = new URL(last.url).hostname;
  };
  try { for (let i = 0; i < 4; i++) { if (i) await sleep(2000); await rd(); } }
  catch (e) { step('Liste de lecture', false, e.message); return finish('bloque', 'La liste de lecture ne répond pas : ' + e.message); }
  const span = (times[times.length - 1] - times[0]) / 1000, avance = seqs[seqs.length - 1] - seqs[0];
  const pollMs = Math.round(polls.reduce((a, x) => a + x, 0) / polls.length), pollMax = Math.max(...polls);
  const segDur = lastSegs.length ? lastSegs.reduce((a, x) => a + x.dur, 0) / lastSegs.length : 2, attendu = span / segDur, tenue = attendu > 0 ? avance / attendu : 1;
  step('Liste de lecture', avance > 0 && tenue >= .7 && !regress, avance > 0 ? '+' + avance + ' segments en ' + span.toFixed(1) + ' s (attendu ≈ ' + attendu.toFixed(1) + ') · ' + pollMs + ' ms par appel (max ' + pollMax + ')' + (target ? ' · durée cible ' + target + ' s' : '') + (regress ? ' · la liste a reculé' : '') : 'la liste ne bouge plus (flux figé)');
  if (!last) return finish('erreur', 'Aucun segment dans la liste de lecture.');
  // on télécharge les deux derniers segments : un seul échantillon ne dit rien de la régularité
  const dls = [];
  for (const sg of lastSegs.slice(-2)) {
    try {
      const t = Date.now(), r = await fetch(sg.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }), ttfb = Date.now() - t, buf = Buffer.from(await r.arrayBuffer());
      if (!r.ok) throw new Error('segment HTTP ' + r.status);
      dls.push({ ms: Date.now() - t, ttfb, octets: buf.length, dur: sg.dur, len: r.headers.get('content-length'), te: r.headers.get('transfer-encoding'), type: r.headers.get('content-type') || '', ranges: r.headers.get('accept-ranges') || '' });
    } catch (e) { step('Segment', false, e.message); return finish('bloque', 'Le segment vidéo ne se télécharge pas : ' + e.message, { hote: host }); }
  }
  const ratios = dls.map(d => d.ms / (d.dur * 1000)), ratio = Math.max(...ratios);
  const kbps = Math.round(dls.reduce((a, d) => a + d.octets * 8 / 1000 / (d.ms / 1000), 0) / dls.length), msMoy = Math.round(dls.reduce((a, d) => a + d.ms, 0) / dls.length), ttfbMax = Math.max(...dls.map(d => d.ttfb));
  const d0 = dls[dls.length - 1], sansLongueur = dls.some(d => !d.len), fragmente = dls.some(d => /chunked/i.test(d.te || ''));
  step('Segments', ratio < 1, dls.map(d => d.ms + ' ms / ' + d.dur.toFixed(1) + ' s (' + Math.round(d.octets / 1024) + ' Ko)').join(' · ') + ' · ' + kbps + ' kb/s · hôte ' + host);
  step('En-têtes (chez Twitch)', true, (d0.len ? 'Content-Length ' + Math.round(Number(d0.len) / 1024) + ' Ko' : 'pas de Content-Length') + (fragmente ? ' · transfert fragmenté (chunked)' : '') + (d0.type ? ' · ' + d0.type : '') + (d0.ranges ? ' · Accept-Ranges ' + d0.ranges : ''));
  // chemin réel des segments pour un lecteur mpv/ffmpeg : c'est LUI qui compte, pas ce que Twitch envoie à ce serveur
  const envP = process.env.TWITCH_SEGMENTS_PROXY, sm = segMode({ headers: { 'user-agent': 'libmpv' } }, c), voulu = (c.seg && c.seg !== 'auto') || envP === '1';
  let wl = null, whyDirect = '';
  if (sm === 'worker') { try { const r = await fetch(segOrigin() + '/s/' + sealLib.seal(last.url) + segExt(last.url), { signal: AbortSignal.timeout(8000) }); await r.arrayBuffer(); wl = { status: r.status, len: r.headers.get('content-length') }; } catch (e) { wl = { err: e.message }; } }
  if (sm === 'direct' && voulu) whyDirect = !sealLib.available() ? 'SECRET absent, donc pas de chiffrement des liens' : c.seg === 'addon' ? 'clé d\'accès ' + akeys.check(c.akey).why : c.seg === 'worker' ? 'SEGMENTS_ORIGIN (Worker Cloudflare) non configuré' : 'TWITCH_SEGMENTS_PROXY=1 ne suffit pas sans Worker (SEGMENTS_ORIGIN) : le passage par ce serveur exige une clé d\'accès dans le profil (mode ordinateur › « Via le serveur de l\'addon »)';
  const tailleOk = sm === 'addon' || (sm === 'worker' && !!(wl && wl.len)) || (sm === 'direct' && !sansLongueur);
  step('Segments côté lecteur (mpv)', tailleOk, sm === 'addon' ? 'via ce serveur : la taille (Content-Length) est toujours annoncée' : sm === 'worker' ? 'via le Worker Cloudflare : ' + (wl && wl.err ? 'injoignable (' + wl.err + ')' : 'HTTP ' + wl.status + (wl.len ? ' · Content-Length ' + Math.round(Number(wl.len) / 1024) + ' Ko' : ' · pas de Content-Length')) : 'direct chez Twitch' + (sansLongueur ? ' : sans taille' : '') + (whyDirect ? ' · le relais voulu n\'est PAS actif : ' + whyDirect : ''));
  const annonce = Math.round((v.bw || 0) / 1000), marge = annonce ? kbps / annonce : 0;
  if (annonce) step('Débit', marge >= 1.5, 'annoncé par Twitch ' + (annonce / 1000).toFixed(1) + ' Mb/s · mesuré ' + (kbps / 1000).toFixed(1) + ' Mb/s (marge ×' + marge.toFixed(1) + ')');
  if (ads) step('Publicité', false, 'marqueurs de pub détectés dans la liste');
  if (disc) step('Discontinuités', true, 'la liste signale ' + disc + ' coupure(s) de timeline (normal en cas de pub ou de changement de serveur)');
  // conseils : ce qu'il faut changer, d'après les mesures
  const conseils = [];
  if (avance <= 0) conseils.push('La liste de lecture est figée : la chaîne a peut-être coupé son flux, ou le serveur Twitch contacté est bloqué. Relance dans une minute.');
  if (regress) conseils.push('La liste de lecture a reculé pendant le test : Twitch a changé de serveur. Une reprise ou un rechargement du flux dans le lecteur est probable.');
  if (ratio >= 1) conseils.push('Les segments arrivent plus lentement qu\'ils ne se lisent : baisse le plafond de qualité, ou utilise un relais de segments (Worker Cloudflare / « Via le serveur de l\'addon ») si ce PC a une connexion limitée.');
  else if (ratio >= .6) conseils.push('Marge faible sur les segments (' + Math.round(ratio * 100) + ' % du temps de lecture) : essaie une qualité plus basse pour stabiliser.');
  if (annonce && marge < 1.5) conseils.push('Le débit mesuré (' + (kbps / 1000).toFixed(1) + ' Mb/s) est proche du débit de la qualité testée (' + (annonce / 1000).toFixed(1) + ' Mb/s) : choisis une qualité inférieure.');
  if (!tailleOk && sm === 'direct') conseils.push(whyDirect ? 'Le relais de segments est demandé mais inactif (' + whyDirect + ') : les segments arrivent donc sans taille à mpv/ffmpeg (Stremio PC), qui peut croire que le flux se termine et le recharger. Le plus simple : dashboard › Vidéo › créer une clé d\'accès, puis sur /config (mode ordinateur) choisir « Via le serveur de l\'addon » et coller la clé.' : 'Les segments arrivent sans taille (Content-Length) à mpv/ffmpeg (Stremio PC), qui peut croire que le flux se termine et le recharger. Active le mode ordinateur sur /config avec « Via le serveur de l\'addon » (clé d\'accès créée dans Vidéo) ou un Worker Cloudflare.');
  if (sm === 'worker' && !tailleOk) conseils.push('Le Worker Cloudflare ne renvoie pas la taille des segments : ' + ((wl && wl.err) || 'vérifie SEGMENTS_ORIGIN et le SECRET du Worker (dashboard › Vidéo)') + '.');
  if (ttfbMax > 1500) conseils.push('Le premier octet met ' + ttfbMax + ' ms à arriver : la latence vers ' + host + ' est élevée (réseau ou région du serveur).');
  if (pollMax > 2000) conseils.push('Un appel à la liste de lecture a pris ' + pollMax + ' ms : le serveur ou le réseau est lent à interroger Twitch.');
  if (ads) conseils.push(c.relay ? 'Des pubs sont présentes dans le flux testé. Consulte la disponibilité des relais dans le dashboard.' : 'Active « Anti-pub » dans les réglages pour essayer le secours Twitch et les relais.');
  if (c.hevc && !auth) conseils.push('Le 1440p est demandé mais aucun compte n\'est lié : lie ton compte dans Paramètres › Compte Twitch.');
  else if (c.hevc && live.compte && live.compte.connecte && !live.variants.some(x => x.h >= 1440)) conseils.push('Compte lié, mais cette chaîne ne diffuse pas en 1440p (ou le lecteur ne le propose pas) : essaie une chaîne qui diffuse en 1440p.');
  out.mesures = { qualite: v.name, hote: host, segments_ms: dls.map(d => d.ms), duree_s: +segDur.toFixed(1), debit_kbps: kbps, debit_annonce_kbps: annonce || undefined, marge_debit: marge ? +marge.toFixed(2) : undefined, ratio_segment: +ratio.toFixed(2), premier_octet_ms: ttfbMax, liste_ms: pollMs, liste_max_ms: pollMax, segments_avance: avance, segments_attendus: +attendu.toFixed(1), content_length: !sansLongueur, chunked: fragmente, chemin: sm, taille_ok: tailleOk, pubs: ads, discontinuites: disc, cible_s: target || undefined };
  out.conseils = conseils;
  const extra = { qualite: v.name, hote: host, segment_ms: msMoy, duree_s: +segDur.toFixed(1), debit_kbps: kbps, pubs: ads || undefined, sans_longueur: sansLongueur || undefined };
  if (avance <= 0) return finish('bloque', 'Le flux est figé : la liste de lecture n\'avance pas.', extra);
  if (ratio >= 1) return finish('bloque', 'Les segments arrivent plus lentement qu\'ils ne se lisent (' + Math.max(...dls.map(d => d.ms)) + ' ms pour ' + segDur.toFixed(1) + ' s) : coupures probables.', extra);
  if (ratio >= .6 || ads || regress || tenue < .7) return finish('lent', ads ? 'Des pubs sont présentes dans ce flux.' : regress ? 'La liste de lecture a reculé : Twitch a changé de serveur, reprises probables.' : tenue < .7 ? 'La liste avance moins vite que prévu (' + avance + ' segments au lieu de ≈' + attendu.toFixed(0) + ') : flux irrégulier.' : 'Les segments arrivent juste à temps (' + Math.max(...dls.map(d => d.ms)) + ' ms pour ' + segDur.toFixed(1) + ' s) : risque de saccades.', extra);
  return finish('ok', 'Flux sain : segments en ' + msMoy + ' ms en moyenne pour ' + segDur.toFixed(1) + ' s de vidéo' + (!tailleOk ? ' (mais les segments arrivent sans taille au lecteur, voir les conseils)' : '') + '.', extra);
}

const mask = v => v ? 'défini' : 'absent';
// Consommation du Worker Cloudflare (dashboard → onglet Vidéo) : API d'analyse de Cloudflare, avec un jeton « Account Analytics : Read ».
// Variables : CF_API_TOKEN, CF_ACCOUNT_ID (32 caractères hexadécimaux), CF_WORKER_NAME (par défaut twitchio-segments). Résultat gardé 5 min.
let cfCache = { at: 0, v: null };
// Réglages changés dans le dashboard : on oublie ce qui avait été calculé avec les anciennes valeurs
conf.onChange(() => { cfCache = { at: 0, v: null }; acctCache = { v: null, exp: 0 }; app = null; proxyCache.clear(); });
async function cfUsage() {
  const tok = process.env.CF_API_TOKEN, acc = String(process.env.CF_ACCOUNT_ID || '').trim(), name = process.env.CF_WORKER_NAME || 'twitchio-segments';
  if (!tok || !acc) return { configured: false };
  if (!/^[a-f0-9]{32}$/i.test(acc) || !/^[A-Za-z0-9_-]{1,63}$/.test(name)) return { configured: true, error: 'CF_ACCOUNT_ID (32 caractères) ou CF_WORKER_NAME invalide' };
  if (cfCache.v && Date.now() - cfCache.at < 300000) return cfCache.v;
  const now = new Date(), iso = d => d.toISOString().replace(/\.\d+Z$/, 'Z'), url = process.env.CF_GRAPHQL_URL || 'https://api.cloudflare.com/client/v4/graphql';
  const day0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), week0 = new Date(day0 - 6 * 864e5), month0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const run = async (since, fields) => {
    const q = '{ viewer { accounts(filter: {accountTag: "' + acc + '"}) { workersInvocationsAdaptive(limit: 10000, filter: {scriptName: "' + name + '", datetime_geq: "' + iso(since) + '", datetime_leq: "' + iso(now) + '"}) { sum { ' + fields + ' } } } } }';
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }), signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || (j.errors && j.errors.length)) throw new Error((j.errors && j.errors[0] && j.errors[0].message) || 'HTTP ' + r.status);
    const rows = ((((j.data || {}).viewer || {}).accounts || [])[0] || {}).workersInvocationsAdaptive || [];
    return rows.reduce((a, x) => { for (const k of Object.keys(x.sum || {})) a[k] = (a[k] || 0) + Number(x.sum[k] || 0); return a; }, {});
  };
  const get = async since => { try { return await run(since, 'requests errors subrequests cpuTimeUs responseBodySize'); } catch { return run(since, 'requests errors subrequests'); } }; // champs facultatifs : repli sur les trois de base
  let v;
  try { const [jour, semaine, mois] = await Promise.all([get(day0), get(week0), get(month0)]); v = { configured: true, ok: true, name, jour, semaine, mois, maj: Date.now() }; }
  catch (e) { v = { configured: true, error: String(e.message).slice(0, 160) }; }
  cfCache = { at: Date.now(), v }; return v;
}
async function segmentsInfo() { // onglet « Vidéo » du dashboard : le Worker répond-il ? que consomme-t-il ?
  const origin = segOrigin(); let worker = { set: !!origin };
  if (origin) {
    const t = Date.now();
    try { const r = await fetch(origin + '/', { signal: AbortSignal.timeout(4000) }), txt = await r.text(), noKey = /SECRET manquant/.test(txt); worker = { set: true, ok: r.ok && !noKey, ms: Date.now() - t, note: noKey ? 'SECRET manquant dans le Worker' : r.ok ? 'répond' : 'HTTP ' + r.status };
      if (worker.ok && sealLib.available()) { // le SECRET du Worker est-il le même que celui de l'addon ?
        const k = await fetch(origin + '/k/' + sealLib.seal('ok'), { signal: AbortSignal.timeout(4000) });
        if (k.status === 403) worker = { ...worker, ok: false, note: 'SECRET du Worker différent de celui de l\'addon (wrangler secret put SECRET)' };
        else if (k.status === 404) worker = { ...worker, ok: false, note: 'Worker à redéployer (npx wrangler deploy) : ancienne version' };
      } }
    catch (e) { worker = { set: true, ok: false, note: 'injoignable : ' + String(e.message).slice(0, 80) }; }
  }
  return { origin, worker, mix: await akeys.mix(), addonAllowed: segAddonOk(), env: { proxy: process.env.TWITCH_SEGMENTS_PROXY ?? '', debug: process.env.DEBUG_HTTP === '1', sealed: sealLib.available() }, cf: await cfUsage() };
}
// veille des pubs (onglet Pub du dashboard) : suit quelques chaînes comme un lecteur et alerte si le flux servi contient une pub
const adwatch = createAdwatch({
  pick: async login => {
    const { primary, alternate } = await playbackSource(login, cfgLib.playback(cfgLib.DEFAULTS, FEAT), null);
    return alternate || (primary.offline ? null : { ...primary, name: 'Flux Twitch' });
  },
  official: login => liveOnce(login, 'site', null), variantsOf, absolutize, UA,
});
const kickRoute = makeKick({ send, json });
const adminRoute = makeAdmin({ adwatch, pwHash: pw => pwHash(pw), send, json, relayReport, methodsReport, probe, segments: segmentsInfo, akeys, check: async (login, c, u) => { const n = cfgLib.playback(cfgLib.normalize(c || {}), FEAT); return checkStream(login, n, u || 'admin', 'admin', n.hevc ? await ownerToken() : null); }, account, alerts, esport, config: () => ({
  relais: allProxies(),
  rows: [
    ['Version', require('./package.json').version, null],
    ['Stockage persistant (fichier JSON)', store.file, store.persistent],
    ['TWITCH_CLIENT_ID', mask(process.env.TWITCH_CLIENT_ID), !!process.env.TWITCH_CLIENT_ID],
    ['TWITCH_CLIENT_SECRET', mask(process.env.TWITCH_CLIENT_SECRET), !!process.env.TWITCH_CLIENT_SECRET],
    ['Catalogue « Lives populaires »', process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET ? 'disponible' : 'vide (clés Twitch manquantes)', !!(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET)],
    ['Compte Twitch lié', acctCache.v ? 'oui' : 'non / pas encore vérifié', acctCache.v ? true : null],
    ['Chiffrement des jetons (SECRET)', sealLib.available() ? 'actif' : 'absent (liaison de compte impossible)', sealLib.available()],
    ['Relais actifs', proxyList().length + ' sur ' + allProxies().length + (process.env.PROXIES ? ' (variable PROXIES)' : ' (liste par défaut)'), null],
  ] }) });

// Profils enregistrés : /u/<id>/… (l'identifiant est le secret). Les réglages sont modifiables sans réinstaller l'addon.
const ID_RE = /^[A-Za-z0-9_-]{16,40}$/;
// Politique de sécurité de la page /config : scripts et styles de la page elle-même, polices Google Fonts, appels réseau uniquement vers l'addon.
// (pour retirer 'unsafe-inline' des scripts : sortir le <script> de lib/pages/config.html dans un fichier .js servi par l'addon)
const CONFIG_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const LIVE_PLAYER_CSP = CONFIG_CSP.replace("script-src 'self' 'unsafe-inline'", "script-src 'self' https://cdnjs.cloudflare.com") + "; media-src 'self' blob:; worker-src 'self' blob:";
async function loadProfile(id) {
  try { const raw = await store.getKey('p:' + id); if (!raw) return null; const p = JSON.parse(raw); return { pseudo: cfgLib.cleanPseudo(p.pseudo), cfg: cfgLib.normalize(p.cfg), pw: typeof p.pw === 'string' ? p.pw : '', reset: p.reset && typeof p.reset.h === 'string' ? { h: p.reset.h, exp: Number(p.reset.exp) || 0 } : null }; } catch { return null; }
}
const pwHash = pw => { const salt = crypto.randomBytes(16); return salt.toString('base64url') + ':' + crypto.scryptSync(String(pw), salt, 32).toString('base64url'); };
const pwCheck = (pw, h) => { try { const [s, k] = String(h).split(':'), a = crypto.scryptSync(String(pw), Buffer.from(s, 'base64url'), 32), b = Buffer.from(k, 'base64url'); return a.length === b.length && crypto.timingSafeEqual(a, b); } catch { return false; } };
const MIN_PW = 8; // longueur minimale d'un NOUVEAU mot de passe (les anciens mots de passe de 6 caractères restent valables)
const fails = new Map(); // essais de mot de passe ratés : 8 par profil et par 10 minutes
const ipFails = new Map(); // et 20 par adresse et par 10 minutes (un même lien d'installation ne permet pas d'essayer des mots de passe sans fin)
const akHits = new Map(); // vérification d'une clé d'accès : 15 par minute et par adresse
const akeyLimited = req => { const ip = store.ipOf(req), n = (akHits.get(ip) || 0) + 1; akHits.set(ip, n); if (akHits.size > 500) akHits.clear(); setTimeout(() => akHits.delete(ip), 60000).unref?.(); return n > 15; };
const ipLocked = ip => { const f = ipFails.get(ip); return !!f && f.n >= 20 && Date.now() - f.t < 600000; };
const ipFailed = ip => { const f = ipFails.get(ip), now = Date.now(); ipFails.set(ip, f && now - f.t < 600000 ? { n: f.n + 1, t: f.t } : { n: 1, t: now }); if (ipFails.size > 2000) ipFails.clear(); };
// Session : après une connexion réussie, le navigateur reçoit un jeton aléatoire (10 min, renouvelé à chaque usage) et garde ça à la place du mot de passe.
const SESS = new Map(), SESS_TTL = 600000;
function newSession(id) {
  const now = Date.now(); for (const [k, v] of SESS) if (v.exp < now) SESS.delete(k);
  if (SESS.size > 2000) SESS.clear();
  const t = crypto.randomBytes(24).toString('base64url'); SESS.set(t, { id, exp: now + SESS_TTL }); return t;
}
function checkSession(t, id) {
  const k = String(t || ''), s = k && SESS.get(k);
  if (!s) return false;
  if (s.exp < Date.now() || s.id !== id) { if (s.exp < Date.now()) SESS.delete(k); return false; }
  s.exp = Date.now() + SESS_TTL; return true;
}
// Code de réinitialisation à usage unique, créé par l'administrateur (valable 24 h) : il remplace le mot de passe pour une seule connexion, on doit alors en choisir un nouveau.
const resetOk = (code, r) => !!r && r.exp > Date.now() && pwCheck(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), r.h);
const locked = id => { const f = fails.get(id); return !!f && f.n >= 8 && Date.now() - f.t < 600000; };
const failed = id => { const f = fails.get(id), now = Date.now(); fails.set(id, f && now - f.t < 600000 ? { n: f.n + 1, t: f.t } : { n: 1, t: now }); if (fails.size > 500) fails.clear(); };
async function configureAlertCatalog(req) {
  const session = readSession(req);
  if (!alerts.isSignedIn(session)) return { error: 'Connecte-toi à ton compte Alertes.', sessionChanged: true };
  if (tooMany(req)) return { error: 'Trop de demandes. Réessaie dans une minute.' };
  let input;
  try { input = JSON.parse(await readBody(req)); } catch { return { error: 'Requête invalide.' }; }
  if (input?.action === 'unlink') return alerts.configureStremio(session);
  if (input?.action !== 'link') return { error: 'Action inconnue.' };
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!ID_RE.test(id)) return { error: 'Identifiant de configuration invalide.' };
  const password = input.password;
  if (typeof password !== 'string' || !password.length || password.length > 100) return { error: 'Saisis le mot de passe de ton profil Stremio.' };
  const ip = store.ipOf(req);
  if (locked(id) || ipLocked(ip)) return { error: 'Trop d’essais. Réessaie dans quelques minutes.' };
  const profile = await loadProfile(id);
  if (!profile?.pw || !pwCheck(password, profile.pw)) {
    failed(id);
    ipFailed(ip);
    return { error: 'Identifiant ou mot de passe du profil Stremio incorrect.' };
  }
  return alerts.configureStremio(session, id, input.timeZone);
}
// Page /Esport : compte Alertes + profil Stremio lié, puis un manifest Esport personnel (/e/<clé>/manifest.json).
async function esportWebApi(req, action) {
  const account = alerts.accountOf(readSession(req));
  if (!account) return { signedOut: true, error: 'Connecte-toi pour continuer.' };
  if (tooMany(req)) return { error: 'Trop de demandes. Réessaie dans une minute.' };
  if (req.method === 'GET') {
    if (action === 'teams') return esportWeb.teams(new URL(req.url, 'http://x').searchParams.get('comp') || '');
    if (action === 'overview') return esportWeb.overview(new URL(req.url, 'http://x').searchParams.get('game') || '');
    const state = await esportWeb.state(account, async id => (await loadProfile(id))?.pseudo || '');
    const { displayName, avatarTheme } = account;
    return { ...state, profile: { displayName, avatarTheme }, notify: esportWeb.waitingOf(account.id), reach: alerts.reach(account.id) };
  }
  let input;
  try { input = JSON.parse(await readBody(req, 64 * 1024)); } catch { return { error: 'Requête invalide.' }; }
  if (input?.action === 'unlink') return esportWeb.unlink(account.id);
  if (input?.action === 'save') return esportWeb.save(account.id, input.choice);
  if (input?.action === 'notify') return { ...await esportWeb.setNotify(account.id, String(input.comp || ''), input.on === true), reach: alerts.reach(account.id) };
  if (input?.action !== 'link') return { error: 'Action inconnue.' };
  // On accepte l'identifiant seul ou le lien complet du manifest.
  const typed = String(input.id || '').trim(), id = /\/u\/([A-Za-z0-9_-]{16,40})(?:\/|$)/.exec(typed)?.[1] || typed;
  if (!ID_RE.test(id)) return { error: 'Colle le lien de ton manifest (…/u/xxxx/manifest.json) ou seulement l’identifiant.' };
  const password = input.password;
  if (typeof password !== 'string' || !password.length || password.length > 100) return { error: 'Saisis le mot de passe de ton profil Stremio.' };
  const ip = store.ipOf(req);
  if (locked(id) || ipLocked(ip)) return { error: 'Trop d’essais. Réessaie dans quelques minutes.' };
  const profile = await loadProfile(id);
  if (!profile?.pw || !pwCheck(password, profile.pw)) {
    failed(id);
    ipFailed(ip);
    return { error: 'Identifiant ou mot de passe du profil Stremio incorrect.' };
  }
  return esportWeb.link(account.id, id, profile.pseudo);
}
async function profileApi(req) {
  if (tooMany(req)) return { ok: false, error: 'trop de demandes, réessaie dans une minute' };
  const AN = siteLib.annOf(await siteLib.load()); // annonce avec blocage : plus de création ni de modification de profil
  const shut = { ok: false, locked: true, error: 'La configuration est fermée pour le moment' + (AN && AN.title ? ' : ' + AN.title : '') + '.' };
  if (AN && AN.lock && (req.method !== 'GET' || new URL(req.url, 'http://x').searchParams.get('id'))) return shut;
  if (req.method === 'GET') {
    const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
    if (!id) return { ok: true, persistent: store.persistent };
    if (!ID_RE.test(id)) return { ok: false, error: 'Lien inconnu' };
    const p = await loadProfile(id);
    if (!p) return { ok: false, error: 'Profil introuvable' };
    return { ok: true, persistent: store.persistent, locked: true }; // jamais de réglages sans mot de passe (ou code de réinitialisation) : l'identifiant seul ne suffit pas
  }
  if (!store.persistent) return { ok: false, persistent: false, error: 'La base de données n\'est pas configurée : utilise le lien classique.' };
  let b = {}; try { b = JSON.parse(await readBody(req)); } catch { return { ok: false, error: 'requête invalide' }; }
  const id0 = String(b.id || ''), pw = String(b.password || '').slice(0, 100), npw = String(b.newPassword || '').slice(0, 100);
  if (b.action === 'alert-follows' && !ID_RE.test(id0)) return { ok: false, error: 'Identifiant de config invalide.' };
  let old = null, sess = '';
  if (id0) {
    if (!ID_RE.test(id0) || !(old = await loadProfile(id0))) return { ok: false, error: 'Profil introuvable' };
    if (checkSession(b.session, id0)) sess = String(b.session);
    else {
      if (b.action === 'alert-follows' && b.session && !pw) return { ok: false, expired: true, error: 'Session expirée. Reconnecte ton profil.' };
      const ip = store.ipOf(req);
      if (locked(id0) || ipLocked(ip)) return { ok: false, error: 'Trop d\'essais : réessaie dans 10 minutes.' };
      if (!old.pw && !(old.reset && old.reset.exp > Date.now())) return { ok: false, error: 'Ce profil n\'a pas de mot de passe : demande un code de réinitialisation à l\'administrateur.' };
      if (!(old.pw ? pwCheck(pw, old.pw) : resetOk(pw, old.reset))) { failed(id0); ipFailed(ip); return { ok: false, bad: true, error: old.pw ? 'Mot de passe incorrect' : 'Code de réinitialisation incorrect' }; }
      sess = newSession(id0);
    }
    if (b.action === 'alert-follows') {
      if (!old.pw) return { ok: false, error: 'Termine la réinitialisation du mot de passe dans /config.' };
      const oauth = old.cfg.tok && sealLib.open(old.cfg.tok);
      if (!oauth) return { ok: false, error: 'Lie ton compte Twitch à ce profil dans /config pour importer tes suivis.' };
      try {
        const channels = await followedAll(oauth);
        return { ok: true, pseudo: old.pseudo, session: sess, channels };
      } catch (e) {
        return { ok: false, error: e.revoked ? 'Le compte Twitch doit être relié dans /config.' : 'Impossible de charger tes suivis Twitch pour le moment.' };
      }
    }
    if (b.action === 'open') {
      const cfg = { ...old.cfg };
      delete cfg.latency;
      return { ok: true, pseudo: old.pseudo, cfg, nopw: !old.pw, session: sess };
    }
  }
  if (!id0) {
    const S = await siteLib.load();
    if (!S.open) return { ok: false, error: 'Les inscriptions sont fermées pour le moment.' };
    if (S.code && String(b.code || '').trim() !== S.code) return { ok: false, bad: 'code', error: 'Code d\'invitation incorrect' };
  }
  if ((!old || !old.pw) && npw.length < MIN_PW) return { ok: false, error: 'Choisis un mot de passe d\'au moins ' + MIN_PW + ' caractères' };
  if (npw && npw.length < MIN_PW) return { ok: false, error: 'Mot de passe : ' + MIN_PW + ' caractères minimum' };
  const pseudo = cfgLib.cleanPseudo(b.pseudo);
  if (pseudo.length < 2) return { ok: false, error: 'Pseudo trop court (2 caractères minimum)' };
  const cfg = cfgLib.normalize({ ...b.cfg, latency: undefined, esport: b.cfg?.esport ?? old?.cfg.esport });
  if (cfg.tok && !sealLib.open(cfg.tok)) cfg.tok = '';
  if (cfg.seg === 'addon') { // vidéo relayée par ce serveur : clé d'accès obligatoire
    const ck = akeys.check(cfg.akey);
    if (!ck.ok) return { ok: false, bad: 'akey', error: cfg.akey ? 'Clé d\'accès ' + ck.why + ' : demande-en une à l\'administrateur.' : 'Une clé d\'accès est nécessaire pour passer par ce serveur : demande-la à l\'administrateur.' };
    const used = await akeys.usedBy(ck.id, id0);
    if (used >= ck.rec.max) return { ok: false, bad: 'akey', error: 'Cette clé est déjà utilisée par ' + used + ' profil' + (used > 1 ? 's' : '') + ' (maximum ' + ck.rec.max + ').' };
  }
  const id = id0 || crypto.randomBytes(16).toString('base64url');
  if (id0) {
    // L'administrateur peut avoir modifié la latence pendant la validation du profil.
    const raw = store.peek('p:' + id0);
    if (!raw) return { ok: false, error: 'Profil introuvable' };
    const latency = JSON.parse(raw).cfg?.latency;
    if (cfgLib.LATENCY.includes(latency)) cfg.latency = latency;
  }
  await store.setKey('p:' + id, JSON.stringify({ pseudo, cfg, pw: npw ? pwHash(npw) : old.pw, maj: Date.now() })); // le code de réinitialisation (s'il y en avait un) est supprimé : à usage unique
  akeys.forget();
  store.log({ k: 'config', u: pseudo, niveau: 'INFO', reglages: summary(cfg), action: id0 ? 'modifiée' : 'créée' });
  return { ok: true, id, pseudo, session: sess || newSession(id) };
}

// Mutualise le chargement en cours. En faible latence, les réponses terminées restent moins longtemps en cache.
const plCache = new Map();
function fetchPlaylist(u) {
  const c = plCache.get(u);
  const started = Date.now(), ttl = FEAT.fast ? 250 : 700;
  if (c && (!c.done || started - c.t < ttl)) return c.p;
  const entry = { t: started, done: false };
  entry.p = fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }).then(async r => {
    const text = await r.text();
    entry.done = true;
    if (!r.ok && plCache.get(u) === entry) plCache.delete(u);
    return { ok: r.ok, status: r.status, url: r.url || u, text, ms: Date.now() - started };
  });
  if (plCache.size >= 100) plCache.delete(plCache.keys().next().value);
  plCache.set(u, entry);
  entry.p.catch(() => { if (plCache.get(u) === entry) plCache.delete(u); });
  return entry.p;
}

// Morceau de vidéo relayé EN FLUX : les octets passent de Twitch au lecteur sans être gardés en mémoire (avant : tout le morceau était chargé en RAM avant l'envoi).
// Content-Length est repris de Twitch (les lecteurs mpv/ffmpeg en ont besoin, voir send()). Sans Content-Length en amont, repli sur l'ancien mode (tampon complet).
const segCount = (akId, n) => { store.incr('seg_addon_n'); store.incr('seg_addon_bytes', n); store.incr('akn:' + akId); store.incr('akb:' + akId, n); store.incr('d:' + store.day() + ':seg_addon_bytes', n); };
async function relaySegment(req, res, u, akId, trace) {
  const started = Date.now(), range = !!req.headers.range;
  let ttfb;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
  res.on('close', () => { clearTimeout(timer); ctl.abort(); }); // lecteur parti : on coupe aussi la connexion vers Twitch
  try {
    const up = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'identity', ...(req.headers.range ? { Range: req.headers.range } : {}) }, signal: ctl.signal });
    ttfb = Date.now() - started;
    res._dbg = 'amont=' + up.status;
    const hd = { 'Cache-Control': 'no-store' };
    for (const k of ['content-range', 'accept-ranges']) if (up.headers.get(k)) hd[k] = up.headers.get(k);
    const type = up.headers.get('content-type') || 'application/octet-stream', cl = up.headers.get('content-length');
    if (up.body && cl && /^\d+$/.test(cl) && !up.headers.get('content-encoding')) {
      res.writeHead(up.status, { 'Content-Type': type, 'Content-Length': cl, ...hd });
      let n = 0; const src = Readable.fromWeb(up.body);
      src.on('data', c => { n += c.length; });
      pipeline(src, res, e => {
        clearTimeout(timer);
        if (n) segCount(akId, n);
        if (trace) playbackLog.segment(trace, { status: up.status, bytes: n, ttfb, ms: Date.now() - started, source: u, range, result: e ? 'Transfert interrompu' : undefined });
      });
      return;
    }
    const buf = Buffer.from(await up.arrayBuffer());
    clearTimeout(timer); segCount(akId, buf.length);
    if (trace) playbackLog.segment(trace, { status: up.status, bytes: buf.length, ttfb, ms: Date.now() - started, source: u, range });
    return send(res, up.status, type, buf, hd);
  } catch (e) {
    clearTimeout(timer);
    if (trace) playbackLog.segment(trace, { status: 502, ttfb, ms: Date.now() - started, source: u, range, result: playbackLog.failure(e).result });
    if (!res.headersSent) return send(res, 502, 'text/plain; charset=utf-8', 'Morceau indisponible');
    res.destroy();
  }
}

async function handler(req, res) {
  let pseudo = '';
  let playbackRequest;
  if (process.env.DEBUG_HTTP === '1') { // diagnostic (désactivé par défaut) : une ligne par requête, avec le lecteur, le statut, les octets envoyés et la durée ; « COUPÉ » = le lecteur a abandonné
    const t = Date.now(), p = String(req.url).split('?')[0].replace(/^\/([ae])\/[^/]+/, '/$1/…').split('/').map(x => (x.length > 30 ? x.slice(0, 10) + '…' : x)).join('/');
    let n = 0; const w = res.write, e = res.end, add = c => { if (typeof c === 'string' || Buffer.isBuffer(c)) n += Buffer.byteLength(c); };
    res.write = function (c, ...a) { add(c); return w.call(this, c, ...a); };
    res.end = function (c, ...a) { add(c); return e.call(this, c, ...a); };
    const line = tag => console.log('[http] ' + new Date().toISOString().slice(11, 23) + ' ' + tag + ' ' + req.method + ' ' + p + ' ua="' + String(req.headers['user-agent'] || '').slice(0, 70) + '"' + (req.headers.range ? ' range=' + req.headers.range : '') + ' → ' + res.statusCode + ' ' + n + ' o ' + (res.getHeader('content-length') ? 'taille annoncée' : 'sans taille') + ' ' + (Date.now() - t) + ' ms ' + (res._dbg || ''));
    res.on('finish', () => line('OK   ')); res.on('close', () => { if (!res.writableFinished) line('COUPÉ'); });
  }
  try {
    const requestUrl = new URL(req.url, 'http://x');
    let seg = requestUrl.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    // adresse personnelle : /c/<pseudo>/<réglages>/... (le pseudo et les réglages voyagent dans l'adresse)
    let cfg = cfgLib.DEFAULTS, base = '', auth = null, alertCatalog = null, esw = null;
    if (seg[0] === 'c' && seg.length >= 3) { pseudo = cfgLib.cleanPseudo(seg[1]); cfg = cfgLib.decode(seg[2]) || cfgLib.DEFAULTS; auth = cfg.hevc && cfg.tok ? sealLib.open(cfg.tok) : null; base = '/c/' + encodeURIComponent(seg[1]) + '/' + seg[2]; seg = seg.slice(3); }
    if (seg[0] === 'u' && ID_RE.test(seg[1] || '')) {
      if (!seg[2]) return send(res, 302, 'text/plain', '', { Location: '/u/' + seg[1] + '/configure' });
      if (seg[2] !== 'configure') {
        const p = await loadProfile(seg[1]);
        if (!p) return send(res, 404, 'text/plain; charset=utf-8', 'Profil introuvable : crée un nouveau lien sur /config', { 'Cache-Control': 'no-store' });
        pseudo = p.pseudo; cfg = p.cfg; auth = cfg.hevc && cfg.tok ? sealLib.open(cfg.tok) : null; base = '/u/' + seg[1];
      }
      seg = seg.slice(2);
    }
    if (!base && seg[0] === 'a') {
      const [, key, resource, type] = seg;
      alertCatalog = alerts.stremioByKey(key);
      const profile = alertCatalog && await loadProfile(alertCatalog.profileId);
      const standard = ['manifest.json', 'p', 'm', 's'].includes(resource);
      const content = type === 'tv' && ['catalog', 'meta', 'stream'].includes(resource);
      if (!profile || (!standard && !content)) {
        return send(res, 404, 'text/plain; charset=utf-8', 'Lien Alertes indisponible.', { 'Cache-Control': 'no-store' });
      }
      pseudo = profile.pseudo;
      cfg = profile.cfg;
      auth = cfg.hevc && cfg.tok ? sealLib.open(cfg.tok) : null;
      base = '/a/' + key;
      seg = seg.slice(2);
    }
    if (!base && seg[0] === 'e') { // manifest Esport personnel créé sur /Esport
      const [, key, resource] = seg;
      esw = esportWeb.byKey(key, alerts.accountActive);
      const profile = esw && await loadProfile(esw.profileId);
      if (!profile || !['manifest.json', 'configure', 'catalog', 'meta', 'stream', 'esport', 'p', 'm', 's'].includes(resource)) {
        return send(res, 404, 'text/plain; charset=utf-8', 'Lien Esport indisponible.', { 'Cache-Control': 'no-store' });
      }
      if (resource === 'configure') return send(res, 302, 'text/plain', '', { Location: '/Esport', 'Cache-Control': 'no-store' });
      pseudo = profile.pseudo;
      cfg = profile.cfg;
      auth = cfg.hevc && cfg.tok ? sealLib.open(cfg.tok) : null;
      base = '/e/' + key;
      seg = seg.slice(2);
    }
    const strip = s => String(s || '').replace(/\.json$/, '');
    // En-têtes de sécurité sur toutes les réponses (la page de configuration ajoute en plus sa politique CSP, voir plus bas)
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (originOf(req).startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    // CORS ouvert (*) seulement pour ce dont Stremio a besoin (manifeste, catalogues, flux, lecture) : jamais pour /api ni /admin,
    // sinon n'importe quel site web pourrait faire appeler ces routes par ses visiteurs. Les pages de l'addon s'appellent elles-mêmes (même origine).
    const isJellyfin = seg[0]?.toLowerCase() === 'jellyfin';
    if (seg[0] !== 'api' && seg[0] !== 'admin' && !isJellyfin) res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (await adminRoute(req, res, seg)) return;
    if (await kickRoute(req, res, seg)) return; // /kicktest : page de test Kick (mot de passe du dashboard)
    const SS = await siteLib.load(), F = FEAT = SS.feat, BR = SS.name.slice(0, 14); store.setLog(F.logs);
    cfg = cfgLib.playback(cfg, F);
    if (!F.hevc) auth = null;
    const maint = () => json(res, { streams: [{ name: '⚠️ Maintenance', title: F.maintMsg || 'Addon en maintenance, réessaie un peu plus tard.', externalUrl: originOf(req) + '/config' }] });
    if (!base && await jellyfinApi(req, res, seg, requestUrl, { name: SS.name, maint: !!F.maint })) return;
    const t0 = Date.now(), dev = store.deviceId(req);
    store.incr('req'); store.incr('d:' + store.day() + ':req');
    if (['stream', 'catalog', 'p', 'manifest.json'].includes(seg[0])) store.uniq(dev);

    if (!seg.length) return send(res, 302, 'text/plain; charset=utf-8', '', { Location: '/config', 'Cache-Control': 'no-store' }); // accueil : redirige vers la page de configuration
    if (!base && seg[0] === 'direct') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, PLAIN_TYPE, 'Méthode non autorisée', { ...DVR_HEADERS, Allow: 'GET, HEAD' });
      if (seg.length === 2 && ['setup.js', 'player.js'].includes(seg[1])) {
        return send(res, 200, 'application/javascript; charset=utf-8', rawPage(seg[1] === 'player.js' ? 'live-player.js' : 'direct.js'), { 'Cache-Control': 'no-cache' });
      }
      if (seg.length !== 1) return send(res, 404, PLAIN_TYPE, 'Adresse inconnue.', DVR_HEADERS);
      if (requestUrl.pathname !== '/direct') return send(res, 302, PLAIN_TYPE, '', { ...DVR_HEADERS, Location: '/direct' + requestUrl.search });
      const fields = { NAME: escH(SS.name), COLOR: SS.color, V: SS.logoV, LIVE_PLAYER: livePlayerMarkup() };
      const html = rawPage('direct.html').replace(/\{\{(NAME|COLOR|V|LIVE_PLAYER)\}\}/g, (_, key) => fields[key]);
      return send(res, 200, 'text/html; charset=utf-8', html, { ...DVR_HEADERS, 'Content-Security-Policy': LIVE_PLAYER_CSP });
    }
    if (base.startsWith('/u/') && seg[0] === 'dvr') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, PLAIN_TYPE, 'Méthode non autorisée', { ...DVR_HEADERS, Allow: 'GET, HEAD' });
      if (seg.length === 4 && seg[1] === 'segment') return dvrSegment(req, res, base, seg[2], seg[3]);
      if (seg.length === 2 && seg[1].endsWith('.m3u8')) return dvrPlaylist(req, res, base, seg[1].slice(0, -5), cfg, F);
      return send(res, 404, PLAIN_TYPE, 'Adresse de lecture inconnue.', DVR_HEADERS);
    }
    if (isJellyfin) {
      const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
      const plain = 'text/plain; charset=utf-8';
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, plain, 'Méthode non autorisée', { ...headers, Allow: 'GET, HEAD' });
      if (!base && seg.length === 2 && seg[1] === 'salon.webp') {
        return send(res, 200, 'image/webp', asset('jellyfin-salon.webp'), { 'Cache-Control': 'public, max-age=86400' });
      }
      if (!base && seg.length === 2 && seg[1] === 'setup.js') {
        return send(res, 200, 'application/javascript; charset=utf-8', rawPage('jellyfin.js'), { 'Cache-Control': 'no-cache' });
      }
      if (!base && seg.length === 1) {
        if (requestUrl.pathname !== '/jellyfin') {
          return send(res, 302, plain, '', { ...headers, Location: '/jellyfin' + requestUrl.search });
        }
        const lists = Object.entries(jellyfin.LISTS).map(([key, { label, hint }]) =>
          '<label class="choice"><input type="checkbox" name="liste" value="' + key + '"' +
          (jellyfin.DEFAULT_LISTS.includes(key) ? ' checked' : '') + '><span class="choice-title">' + escH(label) +
          '</span><span class="choice-help">' + escH(hint) + '</span></label>').join('');
        const fields = { NAME: escH(SS.name), COLOR: SS.color, V: SS.logoV, LISTS: lists, FAST_USER_AGENT: escH(jellyfin.FAST_USER_AGENT), LIVE_PLAYER: livePlayerMarkup() };
        const html = rawPage('jellyfin.html').replace(/\{\{(NAME|COLOR|V|LISTS|FAST_USER_AGENT|LIVE_PLAYER)\}\}/g, (_, key) => fields[key]);
        return send(res, 200, 'text/html; charset=utf-8', html, { ...headers, 'Content-Security-Policy': LIVE_PLAYER_CSP });
      }
      if (base.startsWith('/u/') && seg.length === 4 && seg[1] === 'preview-segment') {
        return dvrSegment(req, res, base, seg[2], seg[3]);
      }
      if (base.startsWith('/u/') && seg.length === 2 && seg[1] === 'preview.m3u8') {
        const login = requestUrl.searchParams.get('chaine') || '';
        return dvrPlaylist(req, res, base, login, cfg, F);
      }
      if (!base.startsWith('/u/') || seg.length !== 2 || !['playlist.m3u', 'guide.xml'].includes(seg[1])) {
        return send(res, 404, plain, 'Adresse Jellyfin introuvable. Ouvre /jellyfin pour obtenir les liens de ton profil.', headers);
      }
      if (F.maint) return send(res, 503, plain, F.maintMsg || 'Addon en maintenance', headers);
      const lists = jellyfin.parseLists(requestUrl.searchParams);
      if (!lists.length) return send(res, 400, plain, 'Choisis au moins une liste : suivies, fr ou top.', headers);
      const oauth = F.followed && lists.includes('suivies') && cfg.tok ? sealLib.open(cfg.tok) : null;
      const enabled = lists.filter(key => key === 'suivies' ? oauth : F.catalog);
      if (!enabled.length) {
        const message = lists.includes('suivies') && F.followed ? 'Lie ton compte Twitch à ton profil sur /config.' : 'Les listes choisies sont désactivées sur ce serveur.';
        return send(res, 400, plain, message, headers);
      }
      const m3u = seg[1] === 'playlist.m3u';
      const type = m3u ? 'application/vnd.apple.mpegurl; charset=utf-8' : 'application/xml; charset=utf-8';
      if (req.method === 'HEAD') { res.writeHead(200, { ...headers, 'Content-Type': type }); return res.end(); }
      try {
        const channels = await jellyfinChannels(enabled, oauth, pseudo);
        const body = m3u ? jellyfin.playlist(channels, originOf(req) + base, lists) :
          jellyfin.guide(channels, await jellyfin.guideData(channels, gqlRaw), { name: SS.name });
        return send(res, 200, type, body, headers);
      } catch (e) {
        if (e.revoked) return send(res, 403, plain, 'Relie ton compte Twitch sur /config.', headers);
        return send(res, 503, plain, 'Impossible de charger les chaînes Twitch pour le moment.', headers);
      }
    }
    if (seg[0] === 'logo.png') {
      const S = await siteLib.load(); let buf = null, type = 'image/png';
      if (S.logoV) { try { const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec((await store.getKey('logo')) || ''); if (m) { type = m[1]; buf = Buffer.from(m[2], 'base64'); } } catch { /* logo par défaut */ } }
      return send(res, 200, type, buf || asset('logo.png'), { 'Cache-Control': 'public, max-age=300' });
    }
    if (seg[0] === 'poster' && seg[1] && POSTER_OVERLAY) {
      const lg = strip(seg[1]).replace(/\.svg$/, '').toLowerCase();
      if (!LOGIN_RE.test(lg)) return send(res, 404, 'text/plain; charset=utf-8', 'Chaîne invalide');
      // Stremio mobile (Android / iOS) ne sait pas afficher les SVG : on leur envoie un JPEG avec le même badge (posterJpeg), ou à défaut la vignette seule.
      // SVG uniquement pour un navigateur ou Stremio de bureau reconnu ; ?svg=1 / ?svg=0 force le choix pour tester.
      const ua = String(req.headers['user-agent'] || ''), force = new URL(req.url, 'http://x').searchParams.get('svg');
      const desktop = /(Windows NT|Macintosh|X11; Linux|CrOS)/i.test(ua) && !/(Android|iPhone|iPad|iPod|Mobile)/i.test(ua);
      const wantSvg = force === '1' ? true : force === '0' ? false : desktop;
      const svg = wantSvg ? await posterSvgLimited(lg) : null;
      if (!wantSvg) { const jpg = await posterJpeg(lg); if (jpg) return send(res, 200, 'image/jpeg', jpg, { 'Cache-Control': 'private, max-age=45', Vary: 'User-Agent' }); }
      if (svg) return send(res, 200, 'image/svg+xml', svg, { 'Cache-Control': 'private, max-age=45', Vary: 'User-Agent' });
      const picture = await posterPicture(lg);
      if (picture) return send(res, 200, picture.type, picture.data, { 'Cache-Control': 'private, max-age=15', Vary: 'User-Agent' });
      return send(res, 200, 'image/png', asset('logo.png'), { 'Cache-Control': 'no-store', Vary: 'User-Agent' });
    }
    if (seg[0] === 'logo.svg') return send(res, 200, 'image/svg+xml', asset('logo.svg'), { 'Cache-Control': 'public, max-age=86400' });
    // Sous /api/alerts : le cookie de session du compte y est envoyé.
    if (!base && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'esport' && seg.length <= 4) {
      if (!['GET', 'POST'].includes(req.method)) return send(res, 405, 'text/plain', 'Méthode non autorisée', { Allow: 'GET, POST' });
      if (req.method === 'POST' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, 'text/plain', 'JSON attendu');
      try { return json(res, await esportWebApi(req, seg[3])); }
      catch { return json(res, { error: 'Esport est momentanément indisponible. Réessaie.' }); }
    }
    if (!base && seg.length === 1 && seg[0] === 'alerte') {
      if (!alerts.isSignedIn(readSession(req))) {
        const next = '/alerte' + new URL(req.url, 'http://x').search;
        return send(res, 302, 'text/plain', '', { Location: '/alerte/connexion?retour=' + encodeURIComponent(next), 'Cache-Control': 'no-store' });
      }
      const page = alerts.publicSettings();
      const fields = { NAME: SS.name, TITLE: page.title, INTRO: page.intro, COLOR: SS.color, REVISION: alertsPageRevision };
      const html = rawPage('alerte.html').replace(/\{\{(NAME|TITLE|INTRO|COLOR|REVISION)\}\}/g, (_, key) => escH(fields[key]));
      return send(res, 200, 'text/html; charset=utf-8', html, { 'Cache-Control': 'no-store', 'Content-Security-Policy': CONFIG_CSP });
    }
    const esportPage = !base && seg[0]?.toLowerCase() === 'esport' && (seg.length === 1 || (seg.length === 2 && seg[1] === 'connexion'));
    // Le cookie de session est limité à « /Esport » (majuscule) : les autres écritures y sont renvoyées.
    if (esportPage && (seg[0] !== 'Esport' || seg.length === 2)) {
      return send(res, 302, 'text/plain', '', { Location: '/Esport' + new URL(req.url, 'http://x').search, 'Cache-Control': 'no-store' });
    }
    const esportLogin = esportPage && (!alerts.isSignedIn(readSession(req)) || new URL(req.url, 'http://x').searchParams.has('mode'));
    if (esportPage && !esportLogin) {
      return send(res, 200, 'text/html; charset=utf-8', esportWeb.page(SS, escH), { 'Cache-Control': 'no-store', 'Content-Security-Policy': CONFIG_CSP });
    }
    if (esportLogin || (!base && seg.length === 2 && seg[0] === 'alerte' && seg[1] === 'connexion')) {
      const fields = { NAME: escH(SS.name), REVISION: alertsAccountRevision };
      const invite = discordInvite(SS);
      fields.DISCORD_LINK = invite ? '<a class="back" href="' + escH(invite) + '" target="_blank" rel="noopener noreferrer">Discord ↗</a>' : '';
      const source = esportLogin ? esportWeb.loginPage(rawPage('alerte-compte.html')) : rawPage('alerte-compte.html');
      const html = source.replace(/\{\{(NAME|REVISION|DISCORD_LINK)\}\}/g, (_, key) => fields[key]);
      return send(res, 200, 'text/html; charset=utf-8', html, { 'Cache-Control': 'no-store', 'Content-Security-Policy': CONFIG_CSP });
    }
    if (!base && seg.length === 1 && ['alerte-compte.webp', 'esport-compte.webp'].includes(seg[0])) {
      return send(res, 200, 'image/webp', asset(seg[0]), { 'Cache-Control': 'public, max-age=86400' });
    }
    if (!base && seg.length === 1 && ['alerte.js', 'alerte-sw.js', 'alerte-compte.js'].includes(seg[0])) {
      return send(res, 200, 'text/javascript; charset=utf-8', rawPage(seg[0]), { 'Cache-Control': 'no-cache' });
    }
    if (!base && seg.length === 1 && seg[0] === 'alerte.webmanifest') {
      return send(res, 200, 'application/manifest+json', JSON.stringify({
        name: SS.name + ' · Alertes', short_name: 'Alertes', start_url: '/alerte', scope: '/alerte', display: 'standalone',
        background_color: '#10111a', theme_color: '#10111a', icons: [{ src: '/logo.svg', sizes: 'any', type: 'image/svg+xml' }],
      }), { 'Cache-Control': 'no-cache' });
    }
    if (!base && seg.length === 2 && seg[0] === 'api' && seg[1] === 'alerts') {
      res.setHeader('X-TwitchIO-Alerts-Revision', alertsPageRevision);
      if (req.method === 'GET') {
        const { paused, telegramAvailable } = alerts.publicSettings();
        return json(res, { publicKey: await alerts.publicKey(), paused, telegramAvailable });
      }
      if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', 'Méthode non autorisée', { Allow: 'GET, POST' });
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, 'text/plain; charset=utf-8', 'JSON attendu');
      if (tooMany(req)) return json(res, { error: 'Trop de demandes. Réessaie dans un instant.' });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return json(res, { error: 'Requête invalide.' }); }
      const session = readSession(req);
      const result = await alerts.action(body, session);
      // Les sessions créées avant la protection de /alerte avaient uniquement le cookie de l’API.
      const promote = body?.action === 'read' && body.resume === true && result.account;
      return json(res, result, promote ? { 'Set-Cookie': ['/alerte', '/Esport'].map(path => sessionCookie(req, session, path)) } : undefined);
    }
    if (!base && seg.length === 3 && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'account') {
      if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', 'Méthode non autorisée', { Allow: 'POST' });
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, 'text/plain; charset=utf-8', 'JSON attendu');
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return json(res, { error: 'Requête invalide.' }); }
      const currentSession = readSession(req);
      const { session, ...result } = await alerts.accountAction(body, currentSession, store.ipOf(req));
      if (result.ok) result.alerts = await alerts.action({ action: 'read', token: body.token }, session ?? currentSession);
      const cookies = session === undefined ? undefined : { 'Set-Cookie': ['/api/alerts', '/alerte', '/Esport'].map(path => sessionCookie(req, session, path)) };
      return json(res, result, cookies);
    }
    if (!base && seg.length === 3 && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'stremio') {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Méthode non autorisée', { Allow: 'POST' });
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, 'text/plain', 'JSON attendu');
      return json(res, await configureAlertCatalog(req));
    }
    if (!base && seg.length === 3 && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'discover' && req.method === 'GET') {
      if (tooMany(req)) return json(res, { error: 'Trop de demandes. Réessaie dans un instant.' });
      // mode=top : les lives les plus regardés de tout Twitch ; sinon lives français (repli sur le top mondial si Twitch n'en renvoie aucun)
      const top = new URL(req.url, 'http://x').searchParams.get('mode') === 'top';
      let lives = top ? await liveStreams('').catch(() => []) || [] : await frenchStreams('').catch(() => []) || [];
      if (!lives.length && !top) lives = await liveStreams('').catch(() => []) || [];
      // La liste générale de Twitch peut omettre cette chaîne même lorsqu'elle est en direct.
      if (!lives.some(channel => channel.login === 'squeezie')) {
        const info = await channelInfo('squeezie');
        if (info?.live) lives = [...lives, { login: 'squeezie', info }].sort(byViewers);
      }
      return json(res, { mode: top ? 'top' : 'fr', channels: lives.slice(0, 24).map(({ login, info }) => ({
        login, name: info.name, avatar: info.avatar, live: true, game: info.game, title: info.title || '', viewers: info.viewers || 0,
      })) });
    }
    if (!base && seg.length === 4 && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'channel' && req.method === 'GET') {
      const login = seg[3].toLowerCase();
      if (!LOGIN_RE.test(login)) return json(res, { error: 'Nom de chaîne invalide.' });
      if (tooMany(req)) return json(res, { error: 'Trop de demandes. Réessaie dans un instant.' });
      const [info, schedule] = await Promise.all([channelInfo(login, true), alertSchedule(login)]);
      if (!info) return json(res, { error: 'Cette chaîne est introuvable ou indisponible.' });
      return json(res, { channel: { login, ...info }, schedule });
    }
    if (!base && seg.length === 3 && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'schedule' && req.method === 'GET') {
      if (tooMany(req)) return json(res, { error: 'Trop de demandes. Réessaie dans un instant.' });
      const logins = [...new Set((new URL(req.url, 'http://x').searchParams.get('channels') || '').split(','))];
      if (logins.length > 12 || !logins.every(login => LOGIN_RE.test(login))) return json(res, { error: 'Choisis entre 1 et 12 chaînes valides.' });
      const schedules = [];
      for (let i = 0; i < logins.length; i += 4) {
        schedules.push(...await Promise.all(logins.slice(i, i + 4).map(async login => ({
          login, ...await alertSchedule(login),
        }))));
      }
      return json(res, { schedules });
    }
    if (!base && seg.length === 3 && seg[0] === 'api' && seg[1] === 'alerts' && seg[2] === 'search' && req.method === 'GET') {
      if (tooMany(req)) return json(res, { error: 'Trop de recherches. Réessaie dans un instant.' });
      const term = new URL(req.url, 'http://x').searchParams.get('q') || '';
      return json(res, { channels: await searchAlertChannels(term) });
    }
    if (seg[0] === 'config' || seg[0] === 'configure') return send(res, 200, 'text/html; charset=utf-8', await configPage(), { 'Cache-Control': 'no-cache', 'Content-Security-Policy': CONFIG_CSP });
    if (seg[0] === 'api' && seg[1] === 'profile') return json(res, await profileApi(req));
    if (seg[0] === 'api' && seg[1] === 'akey') { // POST { k } : la clé ne passe plus dans l'adresse (donc plus dans les journaux d'accès)
      if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', 'Méthode non autorisée', { Allow: 'POST' });
      if (tooMany(req) || akeyLimited(req)) return json(res, { ok: false, why: 'trop de demandes' });
      let kb = {}; try { kb = JSON.parse(await readBody(req)); } catch { return json(res, { ok: false, why: 'requête invalide' }); }
      const ck = akeys.check(String(kb.k || '').slice(0, 40)); return json(res, ck.ok ? { ok: true } : { ok: false, why: ck.why });
    }
    if (seg[0] === 'api' && seg[1] === 'seal' && req.method === 'POST') return json(res, await sealToken(req));
    if (seg[0] === 'api' && seg[1] === 'twitch' && seg[2] === 'start' && req.method === 'POST') return json(res, await deviceStart(req));
    if (seg[0] === 'api' && seg[1] === 'twitch' && seg[2] === 'poll' && req.method === 'POST') return json(res, await devicePoll(req));
    if (seg[0] === 'api' && seg[1] === 'report' && req.method === 'POST') return json(res, await report(req, dev));
    if (esw) {
      if (seg[0] === 'manifest.json') return json(res, esportWeb.manifest(esw, { site: SS, origin: originOf(req), version: MANIFEST.version, pseudo }));
      if (F.maint && seg[0] === 'stream') return maint();
      if (await esportWeb.route(seg, {
        req, res, record: esw, base, origin: originOf(req), maintenance: F.maint, send, json,
        twitchVideo: { cfg, auth, vodMaster, absolutize, variantsOf, byQuality, fetchPlaylist },
      })) return;
      if (!['p', 'm', 's'].includes(seg[0])) return send(res, 404, 'text/plain; charset=utf-8', 'Contenu Esport indisponible', { 'Cache-Control': 'no-store' });
    }
    if (seg[0] === 'manifest.json') {
      if (alertCatalog) {
        return json(res, {
          id: 'community.twitch.lives.alerts',
          version: MANIFEST.version,
          name: SS.name + ' · Alertes',
          description: 'Les directs et les prochains lives des chaînes surveillées sur TwitchIO Alertes.',
          logo: originOf(req) + '/logo.png?v=' + SS.logoV,
          types: ['tv'],
          resources: ['catalog', 'meta', 'stream'],
          idPrefixes: [LIVE_PREFIX, SCHEDULE_PREFIX],
          catalogs: [
            { id: LIVE_CATALOG, type: 'tv', name: 'Alertes · En direct' },
            { id: SCHEDULE_CATALOG, type: 'tv', name: 'Alertes · Calendrier', extra: [{ name: 'skip', isRequired: false }] },
          ],
        });
      }
      if (!pseudo) return send(res, 403, 'text/plain; charset=utf-8', 'Configuration obligatoire : crée ton lien personnel sur ' + originOf(req) + '/config', { 'Cache-Control': 'no-store' }); // manifest « nu » (sans profil) refusé : on ne peut installer l'addon qu'avec un lien généré par /config
      store.log({ k: 'install', u: pseudo || undefined, appareil: cfg.device || undefined, reglages: pseudo ? summary(cfg) : 'défaut', dev }); store.user(pseudo, { cfg: { ...cfg, tok: undefined, compte: !!cfg.tok }, dev: cfg.device });
      const S = await siteLib.load(), mf = { ...MANIFEST, name: S.name, logo: originOf(req) + '/logo.png?v=' + S.logoV }, GL = await Promise.race([gameList(), new Promise(r => setTimeout(() => r(GAMES), 3000))]);
      mf.catalogs = [{ type: 'tv', id: 'twitch-top', name: S.name + ' · Lives par jeu', extra: [{ name: 'genre', isRequired: false, options: GL }] }, ...(S.feat.catalog ? [{ type: 'tv', id: 'twitch-fr', name: S.name + ' · Lives en français', extra: [{ name: 'genre', isRequired: false, options: GL }] }] : []), { type: 'tv', id: 'twitch-find', name: S.name + ' · Lives', extra: [{ name: 'search', isRequired: true }] }]; // « Lives » : uniquement dans la recherche
      // avec un compte lié, « Mes rediffusions » remplace « Rediffusions » à l'accueil (même contenu = doublon) : « Rediffusions » ne sert plus alors qu'à la recherche d'une chaîne quelconque (search obligatoire), et « Mes rediffusions » n'est pas proposée dans la recherche
      const myVods = !!(S.feat.vods && S.feat.followed && auth);
      if (S.feat.vods) mf.catalogs.push({ type: 'series', id: 'twitch-vods', name: S.name + ' · Rediffusions', extra: [{ name: 'search', isRequired: myVods }] });
      if (myVods) mf.catalogs.unshift({ type: 'series', id: 'twitch-myvods', name: S.name + ' · Mes rediffusions', extra: [{ name: 'skip', isRequired: false }] });
      if (auth && S.feat.followed) mf.catalogs = [{ type: 'tv', id: 'twitch-followed', name: S.name + ' · Mes chaînes suivies', extra: [{ name: 'genre', isRequired: false, options: GL }] }, ...mf.catalogs];
      if (cfg.esport?.enabled) {
        try { esport.extendManifest(mf, cfg.esport); } catch { store.log({ k: 'erreur', ou: 'Esport · manifeste', msg: 'Catalogues indisponibles' }); }
      }
      return json(res, pseudo ? { ...mf, name: S.name + ' · ' + pseudo, description: MANIFEST.description + ' — profil de ' + pseudo } : mf);
    }

    if (!alertCatalog && !esw && await esport.route(seg, {
      req, res, profile: pseudo && cfg.esport, base, origin: originOf(req), maintenance: F.maint, send, json,
      twitchVideo: { cfg, auth, vodMaster, absolutize, variantsOf, byQuality, fetchPlaylist },
    })) return;

    if (seg[0] === 'check') { // vérification d'un profil (page de configuration) : serveur, Twitch, relais, compte lié
      const out = { v: require('./package.json').version, maint: !!F.maint, stockage: store.persistent, catalogues: ['Lives par jeu', 'Lives en français'].concat(F.vods ? ['Rediffusions'] : [], auth && F.followed ? ['Mes chaînes suivies'] : []) };
      const timed = async f => { const t = Date.now(); try { return { ok: true, ms: Date.now() - t, ...(await f()) }; } catch (e) { return { ok: false, ms: Date.now() - t, err: String(e.message).slice(0, 120) }; } };
      let sample = null, live = false;
      out.twitch = await timed(async () => { // Twitch répond-il ? (une chaîne quelconque suffit, en ligne ou non)
        const d = await gqlRaw('query { user(login: "twitch") { login } }'); if (!d.user) throw new Error('réponse vide de Twitch');
        sample = 'twitch';
        try { const L = (await liveStreams('')) || []; if (L.length) { sample = L[0].login; live = true; return { n: L.length }; } } catch { /* repli ci-dessous */ }
        if (auth) { try { const L = (await followedChannels(auth)).filter(x => x.info.live); if (L.length) { sample = L[0].login; live = true; return { n: L.length }; } } catch { /* sans live */ } }
        return { n: 0 };
      });
      if (cfg.relay && F.relays) out.relais = await timed(async () => { if (!live) return { nom: null, total: proxyList().length, sansLive: true }; const b = await Promise.race([bestProxy(sample, false), new Promise((_, r) => setTimeout(() => r(new Error('aucun relais ne répond')), 7000))]); if (!b) throw new Error('aucun relais ne répond'); return { nom: b.name, total: proxyList().length }; });
      if (cfg.tok && auth) out.compte = await timed(async () => { const t = await accessToken(sample || 'twitch', 'site', tokOf(auth).cid, { oauth: tokOf(auth).raw, ua: tokOf(auth).ua }), j = JSON.parse(t.value); if (!j.user_id) throw new Error('compte non reconnu par Twitch (jeton expiré ?)'); return { resolution: j.maximum_resolution || '?' }; });
      return json(res, out, { 'Cache-Control': 'no-store' });
    }

    if (seg[0] === 'test' && seg[1]) { // diagnostic lisible
      const login = seg[1].toLowerCase(), out = { chaine: login, serveur_peut_lire_twitch: false };
      if (!LOGIN_RE.test(login)) { out.erreur = 'nom de chaîne invalide'; return json(res, out); }
      try {
        const s = await liveStream(login);
        if (s.offline) { out.resultat = 'La chaîne est hors ligne (le test doit se faire sur un streamer en direct).'; out.serveur_peut_lire_twitch = null; }
        else { out.serveur_peut_lire_twitch = true; out.resultat = 'OK : Twitch fournit le flux à ce serveur.'; out.qualites = s.qualities; out.lien_de_lecture = s.url; }
      } catch (e) { out.erreur = e.message; }
      return json(res, out);
    }

    if (seg[0] === 'm' && seg[1]) { // liste de lecture d'une qualité, nettoyée (mode ordinateur)
      let u = sealLib.open(strip(seg[1]).replace(/\.m3u8$/, ''));
      if (u?.startsWith('[')) {
        // Les lecteurs déjà ouverts continuent de recevoir le direct avec leur ancien lien.
        const [login, signedScope, url] = JSON.parse(u);
        const scope = crypto.createHash('sha256').update(JSON.stringify([login, base, auth || ''])).digest('hex');
        if (scope !== signedScope) return send(res, 403, 'text/plain; charset=utf-8', 'Lien réservé à ce profil');
        u = url;
      }
      const tracked = playbackLog.untag(u);
      u = tracked.url;
      const trace = F.logs ? tracked.trace : null;
      if (trace) playbackRequest = { trace, stage: 'media', start: Date.now() };
      let vodLive = false;
      if (u && u.endsWith(VOD_MARK)) { vodLive = true; u = u.slice(0, -VOD_MARK.length); }
      let live = null; // accepte aussi les anciens liens signés sans groupe ou sans codec
      const lm = u && /#live=([a-z0-9_]{3,25})~(\d+)~(\d+)(?:~(avc|hevc|av1|vp9)?(?:~(hd|high))?)?$/.exec(u);
      if (lm) {
        const h = Number(lm[2]), tier = lm[5] || (h > 1080 ? 'high' : 'hd');
        cfg = cfgLib.forTier(cfg, tier);
        const linked = cfg.liveAdMode === 'swap' && ['hevc', 'av1'].includes(lm[4]) ? auth : null;
        live = { login: lm[1], h, bw: Number(lm[3]), codec: lm[4], mode: cfg.liveAdMode, auth: linked, cfg };
        u = u.slice(0, lm.index);
      }
      if (!u || !/^https:\/\//.test(u)) return send(res, 400, 'text/plain; charset=utf-8', 'Lien invalide');
      const r = await fetchPlaylist(u), t = r.text;
      if (!r.ok || !t.startsWith('#EXTM3U')) {
        const status = r.ok ? 502 : r.status;
        if (trace) playbackLog.write(trace, { stage: 'media', level: 'error', status, upstream: r.status, upstreamMs: r.ms, result: r.ok ? 'Réponse non HLS' : 'Playlist refusée en amont', host: playbackLog.host(r.url), player: playbackLog.player(req), ms: Date.now() - playbackRequest.start, transport: segMode(req, cfg), mode: vodLive ? 'vod' : cfg.adMode });
        return send(res, status, 'text/plain; charset=utf-8', 'Flux indisponible');
      }
      let src = r, continuous, adState, adFailure;
      if (live && cfg.relay && process.env.MIDAD !== '0') {
        live.fmp4 = live.mode === 'swap' && !!live.codec ? /^#EXT-X-MAP:/m.test(t) : null;
        const playbackKey = base + '|' + live.mode + '|' + u;
        const ad = liveAdState(t), announced = ad === 'upcoming' && process.env.MIDAD_PRE !== '0';
        if (ad !== 'clean' && !announced) {
          try {
            const alternate = await adFreeMedia(live);
            src = { ...alternate.r, variant: alternate.variant };
            adState = 'Secours utilisé';
            liveAdReturn.remember(playbackKey, alternate);
            store.incr('midad');
          } catch (e) {
            adState = 'Secours indisponible';
            if (trace) adFailure = playbackLog.failure(e).result;
            store.incr('midad_echec');
          }
        } else {
          if (announced) { adState = 'Pub annoncée'; adFreeMedia(live).catch(() => {}); store.incr('midad_pre'); }
          src = await liveAdReturn.resume(playbackKey, r);
          if (src !== r) adState = 'Secours maintenu';
        }
        if (live.h === 1080 && live.codec === 'avc') {
          const compatible = src === r || (src.variant?.h === live.h && src.variant?.codec === live.codec);
          continuous = liveContinuity(playbackKey, src, { primary: src === r, compatible, clean: src !== r || ad !== 'active' });
        }
      } else if (trace && !vodLive && liveAdState(t) !== 'clean') {
        adState = 'Pub dans la playlist';
      }
      let body = continuous || cleanMedia(absolutize(src.text, src.url));
      if (src !== r) res._dbg = 'sans-pub';
      if (vodLive) body = vodLiveWindow(body);
      if (/cloudfront/.test(u)) body = body.replace(/-unmuted/g, '-muted'); // rediffs réservées aux abonnés : seuls les segments « muted » sont ouverts
      if (!vodLive && !live && /-muted\./.test(body)) body = await recoverMuted(body).catch(() => body); // sons coupés (DMCA) : on essaie de retrouver l'original
      const sm = segMode(req, cfg); res._dbg = 'seg=' + sm;
      if (sm !== 'direct') body = viaAddonSegments(body, originOf(req), base, sm, trace);
      if (trace) playbackLog.media(trace, { body, source: src.url, status: 200, upstream: src.status, upstreamMs: src.ms, ms: Date.now() - playbackRequest.start, transport: sm, reader: playbackLog.player(req), mode: vodLive ? 'vod' : cfg.adMode, ad: adState, note: adFailure, watchLive: !vodLive });
      return send(res, 200, 'application/vnd.apple.mpegurl', body, { 'Cache-Control': 'no-store' });
    }
    if (seg[0] === 's' && seg[1] && !segAddonOk()) return send(res, 403, 'text/plain; charset=utf-8', 'Relais de morceaux désactivé sur ce serveur (SEGMENTS_ADDON=0)');
    const akChk = seg[0] === 's' && seg[1] ? akeys.check(cfg.akey) : null;
    if (akChk && !akChk.ok) return send(res, 403, 'text/plain; charset=utf-8', 'Clé d\'accès requise pour passer par ce serveur (' + akChk.why + ')');
    if (seg[0] === 's' && seg[1]) { // morceau de vidéo relayé avec sa taille (lecteurs mpv/ffmpeg) ; l'adresse est chiffrée par nous : ce n'est pas un relais ouvert
      const id = strip(seg[1]).replace(/\.[a-z0-9]{2,4}$/i, '');
      const token = new URL(req.url, 'http://x').searchParams.get('t');
      const { url: u, trace } = playbackLog.untag(sealLib.open(token ?? id));
      if (!u || !/^https:\/\//.test(u)) return send(res, 400, 'text/plain; charset=utf-8', 'Lien invalide');
      if (token !== null && id !== segmentId(u)) return send(res, 400, 'text/plain; charset=utf-8', 'Segment invalide');
      return relaySegment(req, res, u, akChk.id, F.logs ? trace : null);
    }

    if (seg[0] === 'p' && seg[1]) { // sélectionne la source de lecture automatique
      const login = strip(seg[1]).replace(/\.m3u8$/, '').toLowerCase();
      if (!LOGIN_RE.test(login)) return send(res, 400, 'text/plain; charset=utf-8', 'Nom de chaîne invalide');
      if (alertCatalog && !alertCatalog.logins.includes(login)) return send(res, 404, 'text/plain', 'Chaîne non surveillée');
      if (F.maint) return send(res, 503, 'text/plain; charset=utf-8', 'Addon en maintenance');
      if (F.logs) playbackRequest = { trace: playbackLog.newTrace(login), stage: 'master', start: Date.now() };
      const profile = cfg;
      const fast = cfgLib.fastLatency(profile, FEAT.fast || req.headers?.['user-agent'] === jellyfin.FAST_USER_AGENT);
      const selection = await playbackSource(login, profile, auth, fast);
      const { cfg: selected, primary, alternate, replay } = selection;
      cfg = selected;
      if (primary?.offline) {
        logPlaybackSource(playbackRequest, req, selection, [], segMode(req, cfg), 404, 'Chaîne hors ligne');
        return send(res, 404, 'text/plain; charset=utf-8', 'Chaîne hors ligne');
      }
      const raw = replay?.text || (alternate ? mergedMaster(alternate, primary, cfg) : absolutize(primary.text, primary.url));
      const prepared = await prepareLiveMaster(login, req, profile, selection, auth, cfgLib.filterMaster(raw, cfg, true));
      const { master, startupSource, startupNote } = prepared;
      cfg = prepared.cfg;
      const finalSelection = { ...selection, cfg, startupSource, startupNote };
      const sm = segMode(req, cfg), tagLive = cfg.relay && process.env.MIDAD !== '0' ? login : undefined;
      if (!variantsOf(master).some(v => !v.audio)) {
        logPlaybackSource(playbackRequest, req, finalSelection, variantsOf(raw), sm, 502, 'Aucune qualité compatible');
        return send(res, 502, 'text/plain; charset=utf-8', 'Aucune qualité compatible avec ce profil');
      }
      const source = replay ? 'vod' : startupSource?.name || alternate?.name;
      store.incr('play'); store.top(login); store.user(pseudo, { ch: login, dev: cfg.device }); store.incr('seg_' + sm); store.incr('d:' + store.day() + ':seg_' + sm);
      if (replay) store.incr('vodlive');
      store.log({ k: 'play', u: pseudo || undefined, ch: login, seg: sm, lecteur: String(req.headers['user-agent'] || '').slice(0, 40) || undefined, relais: replay ? 'rediffusion sans pub' : source || 'officiel', ms: Date.now() - t0, appareil: cfg.device || undefined, dev });
      const trace = playbackRequest?.trace;
      const rewritten = replay ? pcMaster(markVodMaster(master), originOf(req), base, 'direct', undefined, undefined, trace)
        : pcOn(cfg) || sm !== 'direct' || tagLive ? pcMaster(master, originOf(req), base, sm, tagLive, cfg.tier, trace) : master;
      const finalMaster = oneAudio(rewritten, req);
      logPlaybackSource(playbackRequest, req, finalSelection, variantsOf(finalMaster), sm, 200, 'Playlist principale servie');
      return send(res, 200, 'application/vnd.apple.mpegurl', finalMaster, { 'Cache-Control': 'no-store', ...(source && { 'X-Relais': source }) });
    }
    if (seg[0] === 'relais' && seg[1]) { // diagnostic : quels relais répondent depuis ce PC ?
      const login = seg[1].toLowerCase();
      if (!LOGIN_RE.test(login)) return json(res, { erreur: 'nom de chaîne invalide' });
      return json(res, await relayReport(login));
    }
    if (seg[1] === 'series' && F.vods) { // rediffusions : chaîne = série, rediffs = saison 1, temps forts = saison 2
      try {
        if (seg[0] === 'catalog' && strip(seg[2]) === 'twitch-myvods') { // toutes mes chaînes suivies, en ligne ou non : on ouvre une chaîne pour voir ses rediffs
          if (!auth || !F.followed) return json(res, { metas: [] });
          const ex = extraOf(seg[3]), q = (ex.get('search') || '').trim().toLowerCase(), skip = Math.max(0, parseInt(ex.get('skip'), 10) || 0);
          const all = (await followedAll(auth)).filter(x => !q || x.name.toLowerCase().includes(q) || x.login.includes(q));
          store.log({ k: 'catalog', u: pseudo || undefined, n: all.length, mesRediffs: true, dev });
          return json(res, { metas: all.slice(skip, skip + 100).map(x => ({ id: 'twitchvod:' + x.login, type: 'series', name: x.name, poster: (logoCache.get(x.login) || {}).v || x.avatar, posterShape: 'square', description: x.live ? '🔴 En direct · ' + fmtN(x.viewers) + ' 👁' : 'Rediffusions de ' + x.name, releaseInfo: x.live ? '🔴 En direct' : undefined })) }, { 'Cache-Control': 'no-store' });
        }
        if (seg[0] === 'catalog') {
          const q = (extraOf(seg[3]).get('search') || '').trim().toLowerCase().replace(/^@/, '');
          let logins = [];
          if (q) logins = LOGIN_RE.test(q) ? [q] : [];
          else if (auth) logins = (await followedChannels(auth).catch(e => { noteRevoked(e, pseudo, auth); return []; })).slice(0, 24).map(x => x.login);
          else logins = ((await liveStreams('').catch(() => [])) || []).slice(0, 24).map(x => x.login);
          const vs = (await withTimeout(Promise.all(logins.map(l => withTimeout(channelVods(l), 6000, null).catch(() => null))), 7000, [])).filter(Boolean);
          store.log({ k: 'catalog', u: pseudo || undefined, n: vs.length, rediffs: true, dev });
          return json(res, { metas: vs.map(v => vodMeta(v)) }, { 'Cache-Control': 'public, s-maxage=60' });
        }
        if (seg[0] === 'subtitles') { // chat de la rediffusion proposé comme sous-titres
          const sm = /^twitchvod:[^:]+:(\d+)$/.exec(strip(seg[2]));
          if (!sm || process.env.VOD_CHAT === '0') return json(res, { subtitles: [] });
          return json(res, { subtitles: [{ id: 'twitchio-chat-' + sm[1], url: originOf(req) + base + '/chat/' + sm[1] + '.vtt', lang: 'Chat Twitch' }] }, { 'Cache-Control': 'public, s-maxage=300' });
        }
        if (seg[0] === 'meta') {
          const login = strip(seg[2]).replace(/^twitchvod:/, '').toLowerCase();
          if (!LOGIN_RE.test(login)) return json(res, { meta: null });
          const [v, socials] = await Promise.all([
            channelVods(login),
            withTimeout(vodChannelSocials(login).catch(() => []), 2500, []),
          ]);
          return json(res, { meta: v ? vodMeta(v, true, socials) : null });
        }
        if (seg[0] === 'stream') {
          if (F.maint) return maint();
          const m = /^twitchvod:([^:]+):(\d+)$/.exec(strip(seg[2]));
          if (!m) return json(res, { streams: [] });
          const vinfo = (async () => { try { const cv = await withTimeout(channelVods(m[1]), 2500, null), n = cv && [...cv.archives, ...cv.highlights].find(x => x.id === m[2]); return n ? { dur: n.lengthSeconds ? dur(n.lengthSeconds) : '', when: ago(n.publishedAt), game: n.game ? n.game.displayName : '' } : {}; } catch { return {}; } })();
          const [vm, vx] = await Promise.all([vodMaster(m[2], auth, null, !!cfg.hevc), vinfo]), vars = variantsOf(vm.text), video = vars.filter(v => !v.audio && cfgLib.keepVariant(v, cfg)).sort(byQuality);
          store.incr('vod'); store.user(pseudo, { ch: m[1], dev: cfg.device }); store.log({ k: 'stream', u: pseudo || undefined, ch: m[1], etat: 'rediff', ms: Date.now() - t0, dev });
          const fixed = video.slice(0, cfg.fixed).map(v => ({ ...fmtLib.render(cfg.fmt, { brand: BR, kind: 'fixed', vod: true, ...vx, h: v.h, fps: v.fps ? (v.fps > 30 ? v.fps : 30) : 0, short: v.h ? v.h + 'p' + (v.fps > 30 ? v.fps : '') : v.name, rawName: v.name }), url: pcOn(cfg) || (vm.direct && sealLib.available()) ? pcUrl(originOf(req), base, v.url, segMode(NOUA, cfg)) : v.url }));
          const auto = { ...fmtLib.render(cfg.fmt, { brand: BR, kind: 'auto', vod: true, ...vx, cap: cfg.cap }), url: originOf(req) + base + '/v/' + m[2] + '.m3u8' };
          return json(res, { streams: [auto, ...fixed] });
        }
      } catch (e) { if (!noteRevoked(e, pseudo, auth)) { store.incr('err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: 'rediffusions', msg: e.message }); }
        const vm = seg[0] === 'stream' && /^twitchvod:[^:]+:(\d+)$/.exec(strip(seg[2])); // rediff illisible (souvent réservée aux abonnés) : lien vers Twitch
        if (vm) return json(res, { streams: [{ name: BR + '\n🔒 Abonnés', title: '🔒 Rediff réservée\naux abonnés ou\nindisponible\n↗ Ouvrir sur Twitch', externalUrl: 'https://www.twitch.tv/videos/' + vm[1] }] });
        return json(res, seg[0] === 'catalog' ? { metas: [] } : seg[0] === 'meta' ? { meta: null } : { streams: [] }); }
    }
    if (seg[0] === 'chat' && seg[1] && F.vods && process.env.VOD_CHAT !== '0') { // chat d'une rediffusion en WebVTT
      const id = strip(seg[1]).replace(/\.vtt$/, '');
      if (!/^\d+$/.test(id)) return send(res, 400, 'text/plain; charset=utf-8', 'Rediffusion invalide');
      try { return send(res, 200, 'text/vtt; charset=utf-8', await vodChat(id), { 'Cache-Control': 'public, max-age=600' }); }
      catch (e) { store.incr('err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: 'chat rediff', msg: e.message }); return send(res, 502, 'text/plain; charset=utf-8', 'Chat indisponible'); }
    }
    if (seg[0] === 'v' && seg[1] && F.vods) { // liste de lecture d'une rediffusion avec le plafond de qualité du profil
      const id = strip(seg[1]).replace(/\.m3u8$/, '');
      if (!/^\d+$/.test(id)) return send(res, 400, 'text/plain; charset=utf-8', 'Rediffusion invalide');
      const vm = await vodMaster(id, auth, null, !!cfg.hevc), fin = pcOn(cfg) || (vm.direct && sealLib.available()) ? pcMaster(vm.text, originOf(req), base, segMode(NOUA, cfg)) : vm.text;
      return send(res, 200, 'application/vnd.apple.mpegurl', cfgLib.filterMaster(fin, cfg), { 'Cache-Control': 'no-store' });
    }
    if (alertCatalog && seg[0] === 'catalog') {
      const catalog = strip(seg[2]), { logins, timeZone } = alertCatalog;
      if (F.maint || !logins.length) return json(res, { metas: [] });
      if (catalog === LIVE_CATALOG) {
        const channels = await Promise.all(logins.map(async login => ({ login, info: await channelInfo(login) })));
        const metas = badge(channels.filter(({ info }) => info?.live).sort(byViewers).map(catalogMeta), req)
          .map(meta => ({ ...meta, id: LIVE_PREFIX + meta.id.slice(7) }));
        return json(res, { metas });
      }
      if (catalog === SCHEDULE_CATALOG) {
        const now = Date.now(), logo = originOf(req) + '/logo.png?v=' + SS.logoV;
        const groups = await Promise.all(logins.map(async login => {
          const { events } = await alertSchedule(login);
          const upcoming = events.filter(event => isUpcoming(event, now));
          if (!upcoming.length) return [];
          const info = await channelInfo(login);
          return upcoming.map(event => ({
            at: Date.parse(event.startAt),
            meta: scheduleMeta(login, event, info, timeZone, logo),
          }));
        }));
        const skip = Math.max(0, parseInt(extraOf(seg[3]).get('skip'), 10) || 0);
        const ordered = groups.flat().sort((a, b) => a.at - b.at);
        const unique = new Map(ordered.map(({ meta }) => [meta.id, meta]));
        return json(res, { metas: [...unique.values()].slice(skip, skip + 100) });
      }
      return json(res, { metas: [] });
    }
    if (alertCatalog && (seg[0] === 'meta' || seg[0] === 'stream')) {
      const id = strip(seg[2]);
      if (id.startsWith(SCHEDULE_PREFIX)) {
        const match = /^twitchschedule:([a-z0-9_]{3,25}):(\d{13})$/.exec(id);
        const login = match?.[1];
        const empty = seg[0] === 'meta' ? { meta: null } : { streams: [] };
        if (!alertCatalog.logins.includes(login)) return json(res, empty);
        const { events } = await alertSchedule(login);
        const event = events.find(item => scheduleId(login, item) === id && Date.parse(item.endAt) > Date.now());
        if (!event) return json(res, empty);
        if (seg[0] === 'meta') {
          const info = await channelInfo(login);
          return json(res, { meta: scheduleMeta(login, event, info, alertCatalog.timeZone, originOf(req) + '/logo.png?v=' + SS.logoV) });
        }
        if (F.maint) return maint();
        if (Date.parse(event.startAt) > Date.now()) {
          return json(res, { streams: [{ name: 'Planning Twitch', externalUrl: 'https://www.twitch.tv/' + login + '/schedule' }] });
        }
        seg[2] = 'twitch:' + login + '.json';
      } else {
        const login = id.startsWith(LIVE_PREFIX) ? id.slice(LIVE_PREFIX.length) : '';
        if (!alertCatalog.logins.includes(login)) return json(res, seg[0] === 'meta' ? { meta: null } : { streams: [] });
        seg[2] = 'twitch:' + login + '.json';
      }
    }
    if (seg[0] === 'catalog' && seg[1] === 'tv' && strip(seg[2]) === 'twitch-followed') {
      if (!auth || !F.followed) return json(res, { metas: [] });
      try {
        const L = byGame((await followedChannels(auth)).filter(x => x.info.live), extraOf(seg[3]).get('genre'), x => x.info.game); // seules les chaînes en direct : les autres apparaissent quand elles passent en ligne
        store.log({ k: 'catalog', u: pseudo || undefined, n: L.length, suivis: true, dev });
        return json(res, { metas: badge(L.map(catalogMeta), req) }, { 'Cache-Control': 'no-store' });
      } catch (e) { if (!noteRevoked(e, pseudo, auth)) { store.incr('err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: 'catalogue des chaînes suivies', msg: e.message }); } return json(res, { metas: [] }); }
    }
    if (seg[0] === 'catalog' && seg[1] === 'tv' && strip(seg[2]) === 'twitch-fr' && F.catalog) { // lives dont la chaîne est en français (par jeu si un genre est choisi)
      const genre = extraOf(seg[3]).get('genre') || '';
      try {
        const L = await frenchStreams(genre);
        if (!L) { store.incr('err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: 'catalogue des lives en français', msg: 'filtre de langue indisponible — ' + frErr }); return json(res, { metas: [] }); }
        store.log({ k: 'catalog', u: pseudo || undefined, n: L.length, jeu: genre || 'populaires', langue: 'fr', dev });
        return json(res, { metas: badge(L.map(catalogMeta), req) }, { 'Cache-Control': 'public, s-maxage=30' });
      } catch (e) { store.incr('err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: 'catalogue des lives en français', msg: e.message }); return json(res, { metas: [] }); }
    }
    if (seg[0] === 'catalog' && seg[1] === 'tv' && (strip(seg[2]) === 'twitch-top' || strip(seg[2]) === 'twitch-find') && F.catalog) { // sans jeu : les plus regardés ; avec un jeu (menu ou recherche) : ses lives
      const ex = extraOf(seg[3]), genre = ex.get('genre'), q = (ex.get('search') || '').trim();
      try {
        if (genre || !q) { const L = await liveStreams(genre || ''); store.log({ k: 'catalog', u: pseudo || undefined, n: L ? L.length : 0, jeu: genre || 'populaires', dev }); return json(res, { metas: badge((L || []).map(catalogMeta), req) }, { 'Cache-Control': 'public, s-maxage=30' }); }
        const gm = q.length >= 3 ? await gameOf(q) : null;
        if (gm) { const L = await withTimeout(liveStreams(gm), 6000, null); if (L && L.length) { store.log({ k: 'catalog', u: pseudo || undefined, n: L.length, jeu: gm, dev }); return json(res, { metas: badge(L.map(catalogMeta), req) }, { 'Cache-Control': 'public, s-maxage=30' }); } }
      } catch (e) { store.incr('err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: 'catalogue des lives par jeu', msg: e.message }); }
    }
    if (seg[0] === 'catalog' && seg[1] === 'tv') {
      const search = seg[3] ? (new URLSearchParams(strip(seg[3])).get('search') || '').trim().toLowerCase().replace(/^@/, '') : '';
      if (search) { // recherche d'une chaîne par son nom complet (pseudo Twitch) : seule la chaîne en direct est proposée, ses rediffs sont dans « Rediffusions »
        if (!LOGIN_RE.test(search)) return json(res, { metas: [] });
        const info = await channelInfo(search);
        if (info && !info.live) return json(res, { metas: [] }); // hors ligne : pas proposée dans les lives
        let meta = info ? metaFromInfo(search, info) : { id: 'twitch:' + search, type: 'tv', name: search, poster: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + search + '-440x248.jpg', posterShape: 'landscape' };
        if (!info) { try { const s = (await helix('/streams', { user_login: search }))[0]; if (s) meta = metaOf(s); } catch { /* sans clés : fiche simple */ } }
        return json(res, { metas: badge([meta], req) });
      }
      let list = [];
      if (!F.catalog) return json(res, { metas: [] });
      try { list = byGame(await helix('/streams', { first: extraOf(seg[3]).get('genre') ? 100 : 50 }), extraOf(seg[3]).get('genre'), x => x.game_name); store.log({ k: 'catalog', n: list.length, dev }); } catch (e) { console.error('catalogue :', e.message); store.incr('err'); store.log({ k: 'erreur', ou: 'catalogue', msg: e.message }); } // sans identifiants : catalogue vide
      return json(res, { metas: badge(list.map(metaOf), req) }, { 'Cache-Control': 'public, s-maxage=30' });
    }
    if (seg[0] === 'meta' && seg[1] === 'tv') {
      const login = strip(seg[2]).replace(/^twitch:/, '').toLowerCase();
      if (!LOGIN_RE.test(login)) return json(res, { meta: null });
      const info = await channelInfo(login);
      let meta = info ? metaFromInfo(login, info) : { id: 'twitch:' + login, type: 'tv', name: login, poster: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-440x248.jpg', posterShape: 'landscape' };
      if (!info) { try { const s = (await helix('/streams', { user_login: login }))[0]; if (s) meta = metaOf(s); } catch { /* fiche minimale */ } }
      if (alertCatalog) meta.id = LIVE_PREFIX + login;
      // liens de la fiche : la chaîne sur Twitch, le catalogue du jeu en cours (dans cet addon), le Discord
      const S = await siteLib.load(), game = info && info.live && info.game ? info.game : (meta.genres && meta.genres[0]) || '';
      meta.links = [{ name: 'Ouvrir sur Twitch', category: 'Twitch', url: 'https://www.twitch.tv/' + login }];
      if (game && !alertCatalog) meta.links.push({ name: game, category: 'Jeu en cours', url: 'stremio:///discover/' + encodeURIComponent(originOf(req) + base + '/manifest.json') + '/tv/twitch-top?genre=' + encodeURIComponent(game) });
      if (S.dcOn && siteLib.DISCORD_RE.test(S.dcUrl)) meta.links.push({ name: 'Rejoins ' + S.name + ' sur Discord', category: 'Discord', url: S.dcUrl });
      if (info && info.live && game && F.catalog && !alertCatalog && process.env.SIMILAR !== '0') { // chaînes similaires : lives français du même jeu, les plus proches en nombre de spectateurs (SIMILAR=0 pour couper)
        try {
          const all = ((await withTimeout(frenchStreams(game).catch(() => null), 2000, null)) || []).filter(x => x.login !== login), me = info.viewers || 0;
          const near = all.sort((a, b) => Math.abs(a.info.viewers - me) - Math.abs(b.info.viewers - me)).slice(0, 6).sort(byViewers);
          for (const x of near) meta.links.push({ name: x.info.name, category: 'Similaires', url: 'stremio:///detail/tv/twitch:' + x.login });
          if (near.length) store.incr('similar');
        } catch { /* sans liste : la fiche reste comme avant */ }
      }
      return json(res, { meta });
    }
    if (seg[0] === 'stream' && seg[1] === 'tv') {
      const login = strip(seg[2]).replace(/^twitch:/, '').toLowerCase();
      if (!LOGIN_RE.test(login)) return json(res, { streams: [] });
      if (F.maint) return maint();
      if (F.logs) playbackRequest = { trace: playbackLog.newTrace(login), stage: 'sources', start: Date.now() };
      const [selection, info] = await Promise.all([playbackSource(login, cfg, auth), Promise.race([channelInfo(login), new Promise(r => setTimeout(() => r(null), 1500))])]);
      const { cfg: selected, primary: s, alternate: b, replay } = selection;
      cfg = selected;
      store.incr('stream'); store.incr('d:' + store.day() + ':stream'); store.user(pseudo, { ch: login, dev: cfg.device });
      const who = { u: pseudo || undefined, appareil: cfg.device || undefined, dev };
      if (s?.offline) { logPlaybackSource(playbackRequest, req, selection, [], segMode(NOUA, cfg), 200, 'Chaîne hors ligne'); store.incr('stream_offline'); store.log({ k: 'stream', ...who, ch: login, etat: 'hors ligne', ms: Date.now() - t0 }); return json(res, { streams: [] }); }
      store.incr(b ? 'stream_relay' : 'stream_official'); store.top(login);
      store.log({ k: 'stream', ...who, ch: login, relais: replay ? 'rediffusion sans pub' : b?.name || 'officiel', relais_ms: b?.ms, ms: Date.now() - t0, plafond: cfg.cap || undefined });
      const raw = replay?.text || (b ? mergedMaster(b, s, cfg) : absolutize(s.text, s.url));
      const vars = variantsOf(cfgLib.filterMaster(raw, cfg, true));
      const relayUrls = b ? new Set(variantsOf(absolutize(b.text, b.url)).map(v => v.url)) : null;
      const video = vars.filter(v => !v.audio && cfgLib.keepVariant(v, cfg)).sort(byQuality);
      // Affichage dans la liste des sources de Stremio : nom court à gauche, détails sur plusieurs lignes à droite.
      const sm0 = segMode(NOUA, cfg);
      logPlaybackSource(playbackRequest, req, selection, video, sm0, 200, video.length ? 'Sources proposées' : 'Aucune qualité compatible');
      const trace = playbackRequest?.trace;
      const liveAdSwitch = cfg.relay && process.env.MIDAD !== '0';
      const adStatus = (switches, filtered) => replay ? 'replay' : switches ? 'active' : filtered ? 'filtered' : 'direct';
      const fixedStatus = v => adStatus(liveAdSwitch, relayUrls?.has(v.url));
      const autoStatus = adStatus(liveAdSwitch, !!b);
      const fixedUrl = v => {
        const origin = originOf(req);
        if (replay) return pcUrl(origin, base, playbackLog.tag(v.url + VOD_MARK, trace, v), 'direct');
        if (liveAdSwitch && cfg.liveAdMode === 'swap' && v.h > 1080 && ['hevc', 'av1'].includes(v.codec)) {
          const query = new URLSearchParams({ h: v.h, fps: v.fps, codec: v.codec });
          return origin + base + '/p/' + login + '.m3u8?' + query;
        }
        if (liveAdSwitch) return liveMediaUrl(origin, base, v.url, login, v, cfg.tier, trace);
        return pcOn(cfg) || sm0 !== 'direct' ? pcUrl(origin, base, playbackLog.tag(v.url, sm0 === 'worker' ? null : trace, v), sm0) : v.url;
      };
      try {
      // Colonne de droite étroite dans Stremio : lignes courtes (≈ 24 caractères) pour ne rien couper.
      const cut = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);
      const nb = info && info.viewers ? fmtN(info.viewers) : '';
      // Mise en forme choisie par la personne (cfg.fmt) : voir lib/format.js
      const gameTxt = info && info.game ? cut(info.game, 22) : '';
      const dOf = v => { const m = /(\d{3,4})p(\d+)?/.exec(v.name) || [], h = Number(m[1] || v.h || 0), f = m[2] || (v.fps > 30 ? String(v.fps) : '30'); return { h, fps: Number(f), short: h ? h + 'p' + (m[2] || (v.fps > 30 ? v.fps : '')) : v.name.replace(/ \(source\)/, ''), rawName: v.name, viewers: nb, game: gameTxt, cap: cfg.cap }; };
      const fixed = video.slice(0, cfg.fixed).map(v => ({ ...fmtLib.render(cfg.fmt, { brand: BR, kind: 'fixed', ...dOf(v), adStatus: fixedStatus(v) }), url: fixedUrl(v) }));
      const auto = { ...fmtLib.render(cfg.fmt, { brand: BR, kind: 'auto', viewers: nb, game: gameTxt, cap: cfg.cap, adStatus: autoStatus }), url: originOf(req) + base + '/p/' + login + '.m3u8' };
      const audio = cfg.audio ? vars.filter(v => v.audio).slice(0, 1).map(v => ({ ...fmtLib.render(cfg.fmt, { brand: BR, kind: 'audio', adStatus: adStatus(false, relayUrls?.has(v.url)) }), url: replay ? fixedUrl(v) : sm0 !== 'direct' ? pcUrl(originOf(req), base, v.url, sm0) : v.url })) : [];
      return json(res, { streams: [auto, ...fixed, ...audio] });
      } catch (e) { // mise en forme impossible : liste simple, pour ne jamais perdre les flux
        store.log({ k: 'erreur', u: pseudo || undefined, ou: 'mise en forme des sources', msg: e.message });
        const plain = video.slice(0, cfg.fixed).map(v => ({ name: BR + ' ' + v.name.replace(/ \(source\)/, ''), title: 'Qualité fixe\n' + fmtLib.adLabel(fixedStatus(v), false), url: fixedUrl(v) }));
        return json(res, { streams: [{ name: 'Twitch', title: 'Qualité automatique\n' + fmtLib.adLabel(autoStatus, false), url: originOf(req) + base + '/p/' + login + '.m3u8' }, ...plain] });
      }
    }
    send(res, 404, 'text/html; charset=utf-8', BLANK);
  } catch (e) {
    if (playbackRequest) playbackLog.write(playbackRequest.trace, { stage: playbackRequest.stage, level: 'error', ...playbackLog.failure(e), ms: Date.now() - playbackRequest.start, player: playbackLog.player(req) });
    console.error('requête :', e.message);
    store.incr('err'); store.incr('d:' + store.day() + ':err'); store.log({ k: 'erreur', u: pseudo || undefined, ou: String(req.url).split('?')[0].replace(/^\/([ae])\/[^/]+/, '/$1/…').slice(0, 60), msg: e.message });
    if (!res.headersSent) json(res, { error: e.message });
  }
}

module.exports = handler;
module.exports.handler = handler;
module.exports._t = { relaySegment, checkerPng, channelLogo, variantsOf, liveStream, usherUrl, metaOf, MANIFEST, absolutize, proxyList, bestProxy };
process.on('unhandledRejection', e => console.error('erreur non gérée :', e && e.message || e));
if (require.main === module) {
  const srv = http.createServer(handler);
  srv.keepAliveTimeout = 65000; // > délai d'inactivité du proxy (Caddy) : sinon réutilisation d'une connexion déjà fermée → 502 ponctuels
  srv.headersTimeout = 66000;
  srv.requestTimeout = 30000;
  srv.listen(PORT, HOST, () => {
    alerts.start();
    adwatch.start();
    // Tournois attendus sur /Esport : vérifiés peu après le démarrage, puis tous les quarts d'heure.
    const esportWait = () => esportWeb.checkNotify(alerts.sendTo).catch(() => console.error('Esport : vérification des tournois attendus impossible.'));
    setTimeout(esportWait, 60e3).unref();
    setInterval(esportWait, 15 * 60e3).unref();
    console.log('TwitchIO sur http://localhost:' + PORT + (process.env.PUBLIC_URL ? '  (adresse publique : ' + process.env.PUBLIC_URL + ')' : ''));
    console.log('Données : ' + store.file + '  ·  Dashboard : http://localhost:' + PORT + '/admin  ·  Configuration : http://localhost:' + PORT + '/config');
  });
}
