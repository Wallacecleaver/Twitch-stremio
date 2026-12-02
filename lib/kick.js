'use strict';
// Kick (phase de test) : /kicktest, une page protégée par le mot de passe du dashboard (ADMIN_PASSWORD).
// Elle vérifie, depuis CE serveur, la chaîne Kick suivante : API du site -> liste HLS -> qualités -> segments (Content-Length).
// Méthode NON officielle (API interne de kick.com), comme pour Twitch : elle peut cesser de fonctionner, ou être bloquée par Cloudflare.
const crypto = require('crypto');
const https = require('https');
const zlib = require('zlib');
const { execFile } = require('child_process');
const store = require('./store');
const sealLib = require('./seal');

const HOSTS = /(^|\.)(kick\.com|live-video\.net|amazonaws\.com|cloudfront\.net|ivs\.rocks)$/i; // seuls hôtes contactés (pas de relais ouvert)
const SLUG = /^[A-Za-z0-9_-]{1,40}$/;
const TRANSPORTS = ['auto', 'https', 'curl', 'fetch'];
const DEFAULTS = { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', timeout: 8000, api: 'v2' };
const pass = () => process.env.ADMIN_PASSWORD || '';
const sig = () => crypto.createHmac('sha256', pass()).update('twitch-kick-v1').digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOf = req => Object.fromEntries(String(req.headers.cookie || '').split(/;\s*/).map(c => c.split(/=(.*)/s).slice(0, 2)));
const authed = req => !!pass() && safeEq(cookieOf(req).kadm || '', sig());
const body = (req, max = 1e4) => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > max) req.destroy(); }); req.on('end', () => r(b)); });
const fails = new Map(); // 8 essais / 10 min / adresse
const okHost = u => { try { const x = new URL(u); return x.protocol === 'https:' && HOSTS.test(x.hostname); } catch { return false; } };

async function rawCfg() { try { return JSON.parse((await store.getKey('kickcfg')) || '{}') || {}; } catch { return {}; } }
async function loadCfg() {
  const o = await rawCfg(), t = Number(o.timeout);
  let csec = ''; try { if (o.csec) csec = sealLib.open(o.csec) || ''; } catch { /* secret illisible */ }
  return {
    ua: typeof o.ua === 'string' && o.ua.trim() ? o.ua.trim().slice(0, 300).replace(/[\r\n]/g, ' ') : DEFAULTS.ua,
    timeout: Number.isFinite(t) ? Math.min(30000, Math.max(2000, Math.round(t))) : DEFAULTS.timeout,
    api: o.api === 'v1' ? 'v1' : 'v2', transport: TRANSPORTS.includes(o.transport) ? o.transport : 'auto',
    cid: typeof o.cid === 'string' ? o.cid.trim().slice(0, 80) : '', csec,
  };
}
const publicCfg = c => ({ ua: c.ua, timeout: c.timeout, api: c.api, transport: c.transport, cid: c.cid, csecSet: !!c.csec });

// requêtes sortantes : Kick (Cloudflare) refuse les clients selon leur empreinte TLS ; on dispose donc de trois transports, essayés dans l'ordre en mode « auto »
const browserHeaders = (cfg, extra, u) => ({
  'User-Agent': cfg.ua, Accept: '*/*', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8', 'Accept-Encoding': 'gzip, deflate, br',
  Referer: 'https://kick.com/', Origin: 'https://kick.com',
  'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"',
  'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': u && /(^|\.)kick\.com$/i.test(u.hostname) ? 'same-origin' : 'cross-site', ...extra,
});
const lowerGet = h => ({ get: k => { const v = h[String(k).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : (v ?? null); } });

function viaHttps(url, cfg, extra, head) { // module https de Node (autre empreinte que fetch)
  return new Promise(resolve => {
    const t = Date.now(); let done = false, req = null, tm = null;
    const end = o => { if (done) return; done = true; clearTimeout(tm); resolve({ ...o, ms: Date.now() - t }); };
    tm = setTimeout(() => { try { req.destroy(); } catch { /* ok */ } end({ err: 'délai dépassé (' + cfg.timeout + ' ms)' }); }, cfg.timeout);
    let u; try { u = new URL(url); } catch { return end({ err: 'adresse invalide' }); }
    req = https.request({ hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'GET', headers: browserHeaders(cfg, extra, u) }, res => {
      const h = lowerGet(res.headers);
      if (head) { res.destroy(); return end({ status: res.statusCode, headers: h }); }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      const st = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : res;
      const chunks = []; let n = 0;
      st.on('data', c => { n += c.length; if (n > 4e6) { req.destroy(); end({ err: 'réponse trop grosse' }); } else chunks.push(c); });
      st.on('end', () => end({ status: res.statusCode, headers: h, body: Buffer.concat(chunks).toString('utf8') }));
      st.on('error', e => end({ err: e.message }));
    });
    req.on('error', e => end({ err: (e && e.code) || e.message }));
    req.end();
  });
}

let curlOk = null; // null : pas encore essayé
function viaCurl(url, cfg, extra) { // sous-processus curl (sans shell)
  return new Promise(resolve => {
    if (curlOk === false) return resolve({ skip: true, err: 'curl n\'est pas installé sur ce serveur', ms: 0 });
    const t = Date.now(); let u; try { u = new URL(url); } catch { return resolve({ err: 'adresse invalide', ms: 0 }); }
    const hd = Object.entries(browserHeaders(cfg, extra, u)).filter(([k]) => !/^accept-encoding$/i.test(k)).flatMap(([k, v]) => ['-H', k + ': ' + v]);
    execFile('curl', ['-sS', '-i', '--compressed', '--max-time', String(Math.ceil(cfg.timeout / 1000)), ...hd, '--', url], { maxBuffer: 8e6, encoding: 'buffer', timeout: cfg.timeout + 2000 }, (e, out) => {
      const ms = Date.now() - t;
      if (e && e.code === 'ENOENT') { curlOk = false; return resolve({ skip: true, err: 'curl n\'est pas installé sur ce serveur', ms }); }
      curlOk = true;
      if (!out || !out.length) return resolve({ err: e ? (String(e.message).split('\n').map(x => x.trim()).filter(Boolean).pop() || 'curl a échoué').replace(/^curl: /, '').slice(0, 100) : 'réponse vide', ms });
      let off = 0, status = 0, block = '';
      for (;;) { // plusieurs blocs d'en-têtes possibles (100 Continue…)
        const i = out.indexOf('\r\n\r\n', off); if (i < 0) break;
        const b = out.subarray(off, i).toString('latin1'), m = /^HTTP\/[\d.]+ (\d{3})/.exec(b); if (!m) break;
        status = +m[1]; block = b; off = i + 4; if (status >= 200) break;
      }
      if (!status) return resolve({ err: 'réponse illisible', ms });
      const h = {}; for (const l of block.split('\r\n').slice(1)) { const k = l.indexOf(':'); if (k > 0) h[l.slice(0, k).trim().toLowerCase()] = l.slice(k + 1).trim(); }
      resolve({ status, headers: lowerGet(h), body: out.subarray(off).toString('utf8'), ms });
    });
  });
}

async function viaFetch(url, cfg, extra, head) {
  const t = Date.now(), ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), cfg.timeout);
  try {
    const r = await fetch(url, { headers: browserHeaders(cfg, extra, new URL(url)), signal: ctl.signal });
    if (head) { try { await r.body?.cancel(); } catch { /* ok */ } return { status: r.status, headers: r.headers, ms: Date.now() - t }; }
    return { status: r.status, headers: r.headers, body: await r.text(), ms: Date.now() - t };
  } catch (e) { return { err: e.name === 'AbortError' ? 'délai dépassé (' + cfg.timeout + ' ms)' : ((e.cause && e.cause.code) || e.message), ms: Date.now() - t }; }
  finally { clearTimeout(tm); }
}

async function send(url, cfg, extra, head) {
  const order = cfg.transport === 'auto' ? ['https', 'curl', 'fetch'] : [cfg.transport], tried = [];
  let first = null;
  for (const name of order) {
    const r = await (name === 'https' ? viaHttps : name === 'curl' ? viaCurl : viaFetch)(url, cfg, extra, head);
    tried.push(name + (r.skip ? ' (indisponible)' : r.err ? ' : ' + r.err : ' : HTTP ' + r.status));
    if (r.skip) { first = first || { ...r, via: name }; continue; }
    r.via = name;
    if (!r.err && r.status !== 403 && r.status !== 429) return { ...r, tried };
    if (!first || first.skip) first = r;
  }
  return { ...first, tried };
}
const getText = (url, cfg, extra) => send(url, cfg, extra, false);
const getHead = (url, cfg) => send(url, cfg, undefined, true);

function parseMaster(text, base) {
  const L = text.split(/\r?\n/), v = [];
  for (let i = 0; i < L.length; i++) {
    if (!L[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const a = L[i], res = /RESOLUTION=(\d+)x(\d+)/.exec(a), bw = /BANDWIDTH=(\d+)/.exec(a), fr = /FRAME-RATE=([\d.]+)/.exec(a), codec = /CODECS="([^"]*)"/.exec(a);
    let u = (L[i + 1] || '').trim(); if (!u || u.startsWith('#')) continue;
    try { u = new URL(u, base).href; } catch { continue; }
    v.push({ w: res ? +res[1] : 0, h: res ? +res[2] : 0, fps: fr ? Math.round(+fr[1]) : 0, bw: bw ? +bw[1] : 0, codec: codec ? codec[1] : '', url: u });
  }
  return v.sort((a, b) => b.bw - a.bw);
}

const why = c => {
  const h = c.headers; let e = ''; try { e = JSON.parse(c.body).error || ''; } catch { /* pas du JSON */ }
  const blocked = /blocked by security policy/i.test(String(e)) || /cloudflare/i.test((h && h.get('server')) || '') || !!(h && h.get('cf-mitigated'));
  return (e ? ' Kick répond : « ' + String(e).slice(0, 80) + ' ».' : '') + (blocked ? ' Kick bloque ce serveur (empreinte TLS ou adresse IP) : essaie un autre transport ou un autre User-Agent dans Réglages.' : '') + (c.tried && c.tried.length > 1 ? ' Essais : ' + c.tried.join(' → ') + '.' : '');
};
const hostOf = u => { try { return new URL(u).hostname; } catch { return 'adresse invalide'; } };
const fmtDur = sec => { sec = Math.round(sec); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return h ? h + ' h ' + String(m).padStart(2, '0') + ' min' : m + ' min ' + String(sec % 60).padStart(2, '0') + ' s'; };
const safeImg = u => (typeof u === 'string' && okHost(u) ? u : '');
const arr = j => Array.isArray(j) ? j : j && typeof j === 'object' ? (['data', 'livestreams', 'videos', 'items'].map(k => j[k]).find(Array.isArray) || null) : null;
async function fetchJson(url, cfg, extra) {
  const r = await getText(url, cfg, { Accept: 'application/json', ...extra });
  if (r.err) return { err: r.err, ms: r.ms, tried: r.tried };
  let j = null; try { j = JSON.parse(r.body); } catch { /* pas du JSON */ }
  return { status: r.status, j, ms: r.ms, headers: r.headers, body: r.body, via: r.via, tried: r.tried };
}
const tryNote = (r, extra) => r.err ? 'échec réseau : ' + r.err + (r.tried && r.tried.length > 1 ? ' (' + r.tried.join(' → ') + ')' : '') : 'HTTP ' + r.status + (r.via ? ' via ' + r.via : '') + (r.status >= 400 ? why(r) : r.j ? (extra || '') : ', pas du JSON' + why(r));

// chaîne HLS commune au live et aux rediffusions : liste principale -> qualités -> liste d'une qualité -> segment
async function hlsChain(pb, cfg, out, vod) {
  const add = (id, label, ok, detail, ms) => out.steps.push({ id, label, ok, detail: String(detail || ''), ms: ms ?? null });
  if (!okHost(pb)) return add('master', 'Adresse du flux', false, 'Hôte inattendu, non contacté : ' + hostOf(pb));
  out.playUrl = pb;
  const m = await getText(pb, cfg);
  if (m.err) return add('master', 'Liste HLS principale', false, 'Échec réseau : ' + m.err, m.ms);
  if (m.status >= 400 || !m.body.startsWith('#EXTM3U')) return add('master', 'Liste HLS principale', false, 'HTTP ' + m.status + ' (liste invalide).' + (m.status === 403 ? ' Le jeton du flux est refusé.' : ''), m.ms);
  let vs = parseMaster(m.body, pb), direct = false;
  if (!vs.length && /#EXTINF/.test(m.body)) { vs = [{ w: 0, h: 0, fps: 0, bw: 0, codec: '', url: pb }]; direct = true; }
  if (!vs.length) return add('master', 'Liste HLS principale', false, 'Aucune qualité trouvée dans la liste.', m.ms);
  out.variants = vs.map(({ url, ...r }) => r);
  add('master', 'Liste HLS principale', true, direct ? 'Liste de segments directe (une seule qualité)' : vs.length + ' qualités : ' + vs.map(x => (x.h ? x.h + 'p' + (x.fps > 30 ? x.fps : '') : 'audio')).join(', '), m.ms);
  const top = vs.find(x => x.h) || vs[0];
  let p = m;
  if (!direct) {
    if (!okHost(top.url)) return add('media', 'Liste d\'une qualité', false, 'Hôte inattendu, non contacté : ' + hostOf(top.url));
    p = await getText(top.url, cfg);
  }
  const lab = 'Liste d\'une qualité' + (top.h ? ' (' + top.h + 'p)' : '');
  if (p.err || p.status >= 400 || !p.body.startsWith('#EXTM3U')) return add('media', lab, false, p.err || 'HTTP ' + p.status, p.ms);
  const segs = p.body.split(/\r?\n/).filter(l => l && !l.startsWith('#'));
  const total = [...p.body.matchAll(/#EXTINF:([\d.]+)/g)].reduce((a, x) => a + Number(x[1]), 0), end = /#EXT-X-ENDLIST/.test(p.body);
  let d = segs.length + ' segments' + (vod ? ' · durée réelle ' + fmtDur(total) : '');
  const flag = vod ? (end ? true : 'warn') : (end ? 'warn' : true);
  if (vod && !end) d += ' · pas de ENDLIST (rediffusion encore en cours ?)'; if (!vod && end) d += ' · ENDLIST présent (le live semble terminé)';
  add('media', lab, segs.length > 0 && flag, d, p.ms);
  if (!segs.length) return;
  let su; try { su = new URL(segs[vod ? 0 : segs.length - 1], top.url).href; } catch { return; }
  if (!okHost(su)) return add('seg', 'Segment vidéo', false, 'Hôte inattendu, non contacté : ' + hostOf(su));
  const s = await getHead(su, cfg);
  if (s.err || s.status >= 400) return add('seg', 'Segment vidéo', false, s.err || 'HTTP ' + s.status, s.ms);
  const len = s.headers.get('content-length'), te = s.headers.get('transfer-encoding');
  if (len) add('seg', 'Segment vidéo (Content-Length)', true, 'Taille annoncée : ' + (len < 10240 ? (len / 1024).toFixed(1) : Math.round(len / 1024)) + ' Ko. Stremio PC (mpv/ffmpeg) ne devrait pas boucler.', s.ms);
  else add('seg', 'Segment vidéo (Content-Length)', 'warn', 'Segment envoyé sans taille' + (te ? ' (' + te + ')' : '') + ' : mpv/ffmpeg peuvent recharger le flux en boucle. Il faudra passer les segments par le Worker ou l\'addon, comme pour Twitch.', s.ms);
}

async function runTest(slug, cfg) {
  const out = { slug, steps: [], variants: [], info: null, playUrl: null };
  const add = (id, label, ok, detail, ms) => out.steps.push({ id, label, ok, detail: String(detail || ''), ms: ms ?? null });
  const c = await getText('https://kick.com/api/' + cfg.api + '/channels/' + encodeURIComponent(slug), cfg, { Accept: 'application/json' });
  if (c.err) { add('chan', 'Chaîne Kick (API ' + cfg.api + ')', false, 'Échec réseau : ' + c.err + (c.tried && c.tried.length > 1 ? ' (' + c.tried.join(' → ') + ')' : ''), c.ms); return out; }
  let j = null; try { j = JSON.parse(c.body); } catch { /* pas du JSON */ }
  if (c.status === 404) { add('chan', 'Chaîne Kick (API ' + cfg.api + ')', false, 'Chaîne introuvable (404). Vérifie le pseudo.', c.ms); return out; }
  if (!j || c.status >= 400) { add('chan', 'Chaîne Kick (API ' + cfg.api + ')', false, 'HTTP ' + c.status + (j ? '' : ', réponse qui n\'est pas du JSON') + '.' + why(c), c.ms); return out; }
  const ls = j.livestream && typeof j.livestream === 'object' ? j.livestream : null;
  out.info = {
    user: (j.user && j.user.username) || j.slug || slug, live: !!ls,
    title: ls ? String(ls.session_title || '') : '', viewers: ls ? (ls.viewer_count ?? ls.viewers ?? null) : null,
    category: ls && Array.isArray(ls.categories) && ls.categories[0] ? String(ls.categories[0].name || '') : '', followers: j.followers_count ?? j.followersCount ?? null,
  };
  add('chan', 'Chaîne Kick (API ' + cfg.api + ')', true, 'HTTP ' + c.status + ' via ' + c.via + ' · ' + out.info.user, c.ms);
  if (!ls) { add('live', 'Live en cours', 'warn', 'Chaîne hors ligne : choisis une chaîne en direct pour tester le flux.'); return out; }
  add('live', 'Live en cours', true, (out.info.viewers != null ? out.info.viewers + ' spectateurs · ' : '') + (out.info.category || 'sans catégorie'));
  const pb = typeof j.playback_url === 'string' ? j.playback_url : '';
  if (!pb) { add('master', 'Adresse du flux (playback_url)', false, 'Absente de la réponse de l\'API ' + cfg.api + '. Essaie l\'autre version.'); return out; }
  await hlsChain(pb, cfg, out, false);
  return out;
}

// ---- catalogue : liste des lives en cours (API officielle si identifiants, sinon endpoints du site essayés dans l'ordre)
let tokC = null;
async function appToken(cfg) {
  if (tokC && tokC.id === cfg.cid && tokC.exp > Date.now() + 3e4) return { tok: tokC.tok };
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), cfg.timeout);
  try {
    const r = await fetch('https://id.kick.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': cfg.ua }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.cid, client_secret: cfg.csec }), signal: ctl.signal });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.access_token) return { err: 'HTTP ' + r.status + (j && j.error ? ' · ' + String(j.error).slice(0, 80) : '') };
    tokC = { id: cfg.cid, tok: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
    return { tok: tokC.tok };
  } catch (e) { return { err: e.name === 'AbortError' ? 'délai dépassé' : ((e.cause && e.cause.code) || e.message) }; } finally { clearTimeout(tm); }
}
const liveItem = (e, official) => {
  const ch = e.channel || {}, cat = (Array.isArray(e.categories) && e.categories[0]) || e.category || {}, th = e.thumbnail;
  return {
    slug: String(e.slug || ch.slug || (ch.user && ch.user.username) || '').toLowerCase(),
    user: String((ch.user && ch.user.username) || e.username || e.slug || ch.slug || ''),
    title: String(e.stream_title || e.session_title || e.title || ''), viewers: e.viewer_count ?? e.viewers ?? null,
    category: String(cat.name || ''), lang: String(e.language || ''), started: String(e.started_at || e.created_at || e.start_time || ''),
    thumb: safeImg(typeof th === 'string' ? th : th && (th.src || th.url)), official: !!official,
  };
};
async function runCatalog(opt, cfg) {
  const out = { tries: [], items: [], source: '' }, n = opt.limit, lg = opt.lang;
  const done = (items, label) => { out.items = items.filter(x => x.slug).slice(0, n); out.source = label; return out; };
  if (cfg.cid && cfg.csec) {
    const t = await appToken(cfg);
    if (t.err) out.tries.push({ label: 'API officielle (jeton)', url: 'https://id.kick.com/oauth/token', note: 'échec : ' + t.err });
    else {
      const u = 'https://api.kick.com/public/v1/livestreams?limit=' + n + '&sort=viewer_count' + (lg ? '&language=' + lg : ''), r = await fetchJson(u, cfg, { Authorization: 'Bearer ' + t.tok });
      const a = !r.err && arr(r.j);
      out.tries.push({ label: 'API officielle', url: u, ms: r.ms, status: r.status, note: a ? a.length + ' lives' : tryNote(r) });
      if (a && a.length) return done(a.map(e => liveItem(e, true)), 'API officielle');
    }
  } else out.tries.push({ label: 'API officielle', url: 'https://api.kick.com/public/v1/livestreams', note: 'ignorée : ajoute un Client ID et un Client Secret dans Réglages (appli créée sur kick.com → Paramètres → Développeur)' });
  const cands = [
    ['Site · stream/livestreams', 'https://kick.com/stream/livestreams/' + (lg || 'en') + '?page=1&limit=' + n + '&sort=desc'],
    ['Site · api/v1/livestreams', 'https://kick.com/api/v1/livestreams?limit=' + n + '&sort=viewer_count_desc' + (lg ? '&language=' + lg : '')],
    ['Site · api/v2/livestreams', 'https://kick.com/api/v2/livestreams?limit=' + n + (lg ? '&language=' + lg : '')],
  ];
  for (const [label, u] of cands) {
    const r = await fetchJson(u, cfg), a = !r.err && arr(r.j);
    out.tries.push({ label, url: u, ms: r.ms, status: r.status, note: a ? a.length + ' lives' : tryNote(r, r.j ? ' (forme de réponse inconnue)' : '') });
    if (a && a.length) return done(a.map(e => liveItem(e, false)), label);
  }
  out.blocked = out.tries.some(t => t.status === 403);
  return out;
}

// ---- rediffusions : liste des VOD d'une chaîne, puis test d'une rediffusion (uuid)
const UUID = /^[0-9a-fA-F-]{36}$/;
const vodItem = e => {
  const v = e.video || {}, ls = e.livestream || e, cat = Array.isArray(ls.categories) && ls.categories[0] ? ls.categories[0] : {}, th = ls.thumbnail || e.thumbnail || e.thumb;
  return {
    uuid: String(v.uuid || e.uuid || ''), title: String(ls.session_title || e.title || e.session_title || ''), durMs: Number(ls.duration ?? e.duration) || null,
    created: String(ls.created_at || e.created_at || ''), views: v.views ?? e.views ?? null, category: String(cat.name || ''),
    thumb: safeImg(typeof th === 'string' ? th : th && (th.src || th.url)),
  };
};
async function runVods(slug, cfg) {
  const out = { tries: [], items: [], source: '' }, s = encodeURIComponent(slug);
  const cands = [['Site · v2 videos', 'https://kick.com/api/v2/channels/' + s + '/videos'], ['Site · v1 videos', 'https://kick.com/api/v1/channels/' + s + '/videos']];
  for (const [label, u] of cands) {
    const r = await fetchJson(u, cfg), a = !r.err && arr(r.j);
    out.tries.push({ label, url: u, ms: r.ms, status: r.status, note: a ? a.length + ' rediffs' : tryNote(r, r.j ? ' (forme de réponse inconnue)' : '') });
    const items = a ? a.map(vodItem).filter(x => UUID.test(x.uuid)) : [];
    if (items.length) { out.items = items; out.source = label; return out; }
  }
  const u = 'https://kick.com/api/' + cfg.api + '/channels/' + s, r = await fetchJson(u, cfg), a = !r.err && r.j && Array.isArray(r.j.previous_livestreams) ? r.j.previous_livestreams : null;
  out.tries.push({ label: 'Site · previous_livestreams (fiche chaîne)', url: u, ms: r.ms, status: r.status, note: a ? a.length + ' rediffs' : tryNote(r, r.j ? ' (pas de previous_livestreams)' : '') });
  const items = a ? a.map(vodItem).filter(x => UUID.test(x.uuid)) : [];
  if (items.length) { out.items = items; out.source = 'Site · previous_livestreams'; }
  out.blocked = !items.length && out.tries.some(t => t.status === 403);
  return out;
}
async function runVod(uuid, cfg) {
  const out = { uuid, steps: [], variants: [], info: null, playUrl: null };
  const add = (id, label, ok, detail, ms) => out.steps.push({ id, label, ok, detail: String(detail || ''), ms: ms ?? null });
  const u = 'https://kick.com/api/v1/video/' + uuid, r = await fetchJson(u, cfg);
  if (r.err) { add('vod', 'Rediffusion Kick (api/v1/video)', false, 'Échec réseau : ' + r.err + (r.tried && r.tried.length > 1 ? ' (' + r.tried.join(' → ') + ')' : ''), r.ms); return out; }
  if (!r.j || r.status >= 400) { add('vod', 'Rediffusion Kick (api/v1/video)', false, 'HTTP ' + r.status + (r.via ? ' via ' + r.via : '') + (r.status === 404 ? ' : rediffusion introuvable.' : '.') + (r.status >= 400 ? why(r) : ''), r.ms); return out; }
  const j = r.j, ls = j.livestream || {}, src = [j.source, j.video && j.video.source, j.playback_url, j.url].find(x => typeof x === 'string' && /^https:/.test(x)) || '';
  out.info = { user: String((ls.channel && ls.channel.user && ls.channel.user.username) || ''), title: String(ls.session_title || ''), views: j.views ?? (j.video && j.video.views) ?? null };
  add('vod', 'Rediffusion Kick (api/v1/video)', !!src, src ? 'HTTP ' + r.status + (out.info.title ? ' · ' + out.info.title.slice(0, 60) : '') : 'Réponse sans adresse de lecture (champ source absent). Clés reçues : ' + Object.keys(j).slice(0, 12).join(', '), r.ms);
  if (src) await hlsChain(src, cfg, out, true);
  return out;
}

const CSS = ':root{color-scheme:dark;--bg:#0e0e10;--c:#18181b;--b:#2a2a30;--t:#efeff1;--m:#adadb8;--a:#9146ff;--ok:#2fd27a;--w:#f5a524;--ko:#ff5c5c}*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--t);padding:24px 16px}.w{max-width:760px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0 0 12px}p.s{color:var(--m);margin:0 0 20px}.card{background:var(--c);border:1px solid var(--b);border-radius:12px;padding:18px;margin-bottom:16px}label{display:block;color:var(--m);font-size:13px;margin:10px 0 4px}input,select{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--b);background:#0e0e10;color:var(--t);font:inherit}.r{display:flex;gap:8px}.r>*{flex:1}.r>button{flex:0 0 auto}button{padding:10px 16px;border:0;border-radius:8px;background:var(--a);color:#fff;font:inherit;font-weight:600;cursor:pointer}button.g{background:#2a2a30}button:disabled{opacity:.5;cursor:wait}.st{display:flex;gap:10px;padding:8px 0;border-top:1px solid var(--b)}.st:first-child{border-top:0}.i{width:22px;flex:none;text-align:center}.ok{color:var(--ok)}.warn{color:var(--w)}.ko{color:var(--ko)}.d{color:var(--m);font-size:13px;word-break:break-word}.ms{margin-left:auto;color:var(--m);font-size:12px;white-space:nowrap}table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:5px 8px;text-align:left;border-top:1px solid var(--b)}video{width:100%;border-radius:8px;background:#000;margin-top:10px}.n{color:var(--m);font-size:12px;margin-top:8px}.tabs{display:flex;gap:6px;margin-bottom:16px;flex-wrap:wrap}.tb{background:#2a2a30;color:var(--m)}.tb.on{background:var(--a);color:#fff}.row{display:flex;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--b)}.row img{width:96px;height:54px;object-fit:cover;border-radius:6px;background:#0e0e10;flex:none}.row button{flex:none;padding:6px 10px;font-size:13px}.g1{flex:1;min-width:0}.g1 div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tl{margin-top:12px;border-top:1px solid var(--b);padding-top:8px}[hidden]{display:none!important}';

const LOGIN = '<h1>Kick · test</h1><p class=s>Même mot de passe que le dashboard <code>/admin</code>.</p><div class=card><label>Mot de passe</label><div class=r><input id=pw type=password autocomplete=current-password><button id=go>Entrer</button></div><div id=err class="d ko"></div></div>' +
  '<script>const $=s=>document.querySelector(s);async function go(){const r=await fetch("/kicktest/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("#pw").value})}).then(r=>r.json()).catch(()=>({ok:false,error:"Serveur injoignable."}));if(r.ok)location.reload();else $("#err").textContent=r.error||"Erreur."}$("#go").onclick=go;$("#pw").onkeydown=e=>{if(e.key==="Enter")go()}</script>';

const APP = String.raw`<h1>Kick · test</h1><p class=s>Vérifie, depuis ce serveur, ce que Kick donne : un live, le catalogue, les rediffusions. Méthode non officielle.</p>
<div class=tabs><button class="tb on" data-t=live>Live</button><button class=tb data-t=cat>Catalogue</button><button class=tb data-t=vod>Rediffusions</button><button class=tb data-t=cfg>Réglages</button></div>
<div id=t-live class=tp><div class=card><h2>Tester une chaîne</h2><label>Pseudo Kick (en direct de préférence)</label><div class=r><input id=slug placeholder="ex : xqc" autocapitalize=off spellcheck=false><button id=run>Tester</button></div><div id=res></div></div></div>
<div id=t-cat class=tp hidden><div class=card><h2>Catalogue des lives</h2><div class=r><div><label>Langue</label><select id=clang><option value=fr>Français</option><option value=en>Anglais</option><option value=es>Espagnol</option><option value=de>Allemand</option><option value="">Toutes</option></select></div><div><label>Nombre</label><select id=clim><option>12</option><option selected>24</option><option>48</option></select></div><button id=cgo style="align-self:flex-end">Charger</button></div><div id=cres></div></div></div>
<div id=t-vod class=tp hidden><div class=card><h2>Rediffusions d'une chaîne</h2><label>Pseudo Kick</label><div class=r><input id=vslug placeholder="ex : xqc" autocapitalize=off spellcheck=false><button id=vgo>Lister</button></div><div id=vres></div></div><div class=card><h2>Ou teste une rediffusion directement</h2><label>Lien ou identifiant (ex : kick.com/chaine/videos/01a2…)</label><div class=r><input id=vurl placeholder="https://kick.com/…/videos/…" autocapitalize=off spellcheck=false><button id=vdo>Tester</button></div></div><div class=card id=vcard hidden><h2>Test d'une rediffusion</h2><div id=vtest></div></div></div>
<div id=t-cfg class=tp hidden><div class=card><h2>Réglages du test</h2><label>User-Agent envoyé à Kick</label><input id=ua><div class=r><div><label>Délai (ms)</label><input id=to type=number min=2000 max=30000 step=500></div><div><label>API du site</label><select id=api><option value=v2>v2 (recommandée)</option><option value=v1>v1 (repli)</option></select></div></div>
<label>Transport réseau (Kick filtre selon l'empreinte TLS)</label><select id=tp><option value=auto>Automatique : https, puis curl, puis fetch</option><option value=https>https (module Node)</option><option value=curl>curl (sous-processus)</option><option value=fetch>fetch (Node)</option></select>
<h2 style="margin-top:18px">API officielle de Kick (facultatif)</h2><p class=d style="margin:0 0 4px">Pour le catalogue : crée une appli sur kick.com (Paramètres → Développeur) et colle ses identifiants. Le secret est chiffré avec SECRET.</p><label>Client ID</label><input id=cid autocomplete=off><label>Client Secret</label><input id=csec type=password autocomplete=off placeholder="laisser vide pour ne pas le changer">
<div class=r style="margin-top:14px"><button id=save>Enregistrer</button><button class=g id=rst>Valeurs par défaut</button></div><div id=cm class=d style="margin-top:8px"></div></div></div>
<div class=card id=pl hidden><h2>Qualités</h2><table id=vt></table><div class=r style="margin-top:12px"><button class=g id=play>Lire dans le navigateur</button><button class=g id=copy>Copier le lien m3u8</button></div><video id=vid controls playsinline hidden></video><div class=n>Le lien du flux est signé : c'est un secret, ne le partage pas.</div></div>
<div class=n><a href="/admin" style="color:var(--m)">← Dashboard</a> · <a href="#" id=out style="color:var(--m)">Se déconnecter</a></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.13/hls.min.js"></script><script>
const $=s=>document.querySelector(s);let playUrl="";
const api=(p,o)=>fetch("/kicktest/api/"+p,o).then(r=>r.json()).catch(()=>({ok:false,error:"Serveur injoignable."}));
const mk=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
const fd=s=>{s=Math.round(s);const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h?h+" h "+String(m).padStart(2,"0"):m+" min"};
function show(t){document.querySelectorAll(".tp").forEach(e=>e.hidden=e.id!=="t-"+t);document.querySelectorAll(".tb").forEach(b=>b.classList.toggle("on",b.dataset.t===t))}
document.querySelectorAll(".tb").forEach(b=>b.onclick=()=>show(b.dataset.t));
function tries(R,list){const d=mk("div","tl");d.append(mk("div","d","Endpoints essayés :"));for(const t of list){const e=mk("div","d");e.append(mk("b","",t.label+" "),mk("span","",(t.ms!=null?"("+t.ms+" ms) ":"")+t.note));e.title=t.url||"";d.append(e)}R.append(d)}
function result(R,r){R.replaceChildren();$("#pl").hidden=true;playUrl="";
if(!r.steps){R.append(mk("div","d ko",r.error||"Erreur."));return}
const i=r.info;if(i&&(i.title||i.user)){R.append(mk("div","d",[i.user,i.title,i.viewers!=null?i.viewers+" spectateurs":"",i.views!=null?i.views+" vues":"",i.followers!=null?i.followers+" abonnés":""].filter(Boolean).join(" · ")))}
for(const t of r.steps){const e=mk("div","st");const k=t.ok===true?"ok":t.ok==="warn"?"warn":"ko";e.append(mk("div","i "+k,t.ok===true?"✓":t.ok==="warn"?"!":"✕"));const m=mk("div");m.append(mk("div","",t.label),mk("div","d",t.detail));e.append(m);if(t.ms!=null)e.append(mk("div","ms",t.ms+" ms"));R.append(e)}
if(r.variants&&r.variants.length){const T=$("#vt");T.replaceChildren();const h=mk("tr");for(const x of ["Qualité","i/s","Débit","Codec"])h.append(mk("th","",x));T.append(h);for(const v of r.variants){const tr=mk("tr");tr.append(mk("td","",v.h?v.h+"p":"audio"),mk("td","",v.fps||""),mk("td","",v.bw?(v.bw/1e6).toFixed(1)+" Mb/s":""),mk("td","",v.codec));T.append(tr)}playUrl=r.playUrl||"";$("#pl").hidden=false;$("#vid").hidden=true}}
function fill(c){if(!c)return;$("#ua").value=c.ua;$("#to").value=c.timeout;$("#api").value=c.api;$("#tp").value=c.transport||"auto";$("#cid").value=c.cid||"";$("#csec").value="";$("#csec").placeholder=c.csecSet?"secret enregistré (laisser vide pour le garder)":"laisser vide pour ne pas le changer"}
async function post(a){const r=await api("config",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(a)});fill(r.cfg);$("#cm").textContent=r.ok?"Enregistré.":(r.error||"Erreur.")}
$("#save").onclick=()=>{const a={ua:$("#ua").value,timeout:+$("#to").value,api:$("#api").value,transport:$("#tp").value,cid:$("#cid").value};if($("#csec").value)a.csec=$("#csec").value;post(a)};
$("#rst").onclick=()=>post({reset:true});
$("#run").onclick=async()=>{const b=$("#run"),R=$("#res"),s=$("#slug").value.trim();if(!s)return;b.disabled=true;R.replaceChildren(mk("div","d","Test en cours…"));result(R,await api("test?slug="+encodeURIComponent(s)));b.disabled=false};
$("#slug").onkeydown=e=>{if(e.key==="Enter")$("#run").click()};
$("#cgo").onclick=async()=>{const R=$("#cres"),b=$("#cgo");b.disabled=true;R.replaceChildren(mk("div","d","Chargement…"));const r=await api("catalog?lang="+$("#clang").value+"&limit="+$("#clim").value);b.disabled=false;R.replaceChildren();
if(!r.tries){R.append(mk("div","d ko",r.error||"Erreur."));return}
R.append(mk("div","d"+(r.source?"":" ko"),r.source?"Source : "+r.source+" · "+r.items.length+" lives":r.blocked?"Kick refuse les requêtes de ce serveur (403) : ce n'est pas une liste vide. Voir les endpoints ci-dessous et le transport dans Réglages.":"Aucun endpoint n'a donné de liste."));
for(const it of r.items){const e=mk("div","row"),im=mk("img");if(it.thumb){im.src=it.thumb;im.referrerPolicy="no-referrer";im.loading="lazy"}e.append(im);const m=mk("div","g1");m.append(mk("div","",(it.user||it.slug)+(it.category?" · "+it.category:"")),mk("div","d",it.title),mk("div","d",(it.viewers!=null?it.viewers+" spectateurs":"")+(it.lang?" · "+it.lang:"")));e.append(m);
const b1=mk("button","g","Tester");b1.onclick=()=>{$("#slug").value=it.slug;show("live");$("#run").click()};const b2=mk("button","g","Rediffs");b2.onclick=()=>{$("#vslug").value=it.slug;show("vod");$("#vgo").click()};e.append(b1,b2);R.append(e)}
tries(R,r.tries)};
$("#vgo").onclick=async()=>{const R=$("#vres"),b=$("#vgo"),s=$("#vslug").value.trim();if(!s)return;b.disabled=true;R.replaceChildren(mk("div","d","Chargement…"));$("#vcard").hidden=true;const r=await api("vods?slug="+encodeURIComponent(s));b.disabled=false;R.replaceChildren();
if(!r.tries){R.append(mk("div","d ko",r.error||"Erreur."));return}
R.append(mk("div","d"+(r.source?"":" ko"),r.source?"Source : "+r.source+" · "+r.items.length+" rediffusions":r.blocked?"Kick refuse les requêtes de ce serveur (403) : ce n'est pas qu'il n'y a pas de rediffs. Essaie un autre transport dans Réglages, ou teste directement le lien d'une rediffusion ci-dessous.":"Aucune rediffusion trouvée pour cette chaîne."));
for(const it of r.items){const e=mk("div","row"),im=mk("img");if(it.thumb){im.src=it.thumb;im.referrerPolicy="no-referrer";im.loading="lazy"}e.append(im);const m=mk("div","g1");m.append(mk("div","",it.title||"(sans titre)"),mk("div","d",[it.category,it.durMs?fd(it.durMs/1000)+" (annoncée)":"",it.created?it.created.slice(0,10):"",it.views!=null?it.views+" vues":""].filter(Boolean).join(" · ")));e.append(m);
const t=mk("button","g","Tester");t.onclick=async()=>{const V=$("#vtest");$("#vcard").hidden=false;V.replaceChildren(mk("div","d","Test en cours…"));result(V,await api("vod?uuid="+encodeURIComponent(it.uuid)))};e.append(t);R.append(e)}
tries(R,r.tries)};
$("#vdo").onclick=async()=>{const m=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec($("#vurl").value);const V=$("#vtest");$("#vcard").hidden=false;if(!m){V.replaceChildren(mk("div","d ko","Aucun identifiant de rediffusion dans ce texte."));return}V.replaceChildren(mk("div","d","Test en cours…"));result(V,await api("vod?uuid="+m[0]))};
$("#vurl").onkeydown=e=>{if(e.key==="Enter")$("#vdo").click()};
$("#vslug").onkeydown=e=>{if(e.key==="Enter")$("#vgo").click()};
$("#play").onclick=()=>{if(!playUrl)return;const v=$("#vid");v.hidden=false;if(window.Hls&&Hls.isSupported()){if(window._h)window._h.destroy();window._h=new Hls();window._h.loadSource(playUrl);window._h.attachMedia(v)}else v.src=playUrl;v.play().catch(()=>{})};
$("#copy").onclick=async()=>{try{await navigator.clipboard.writeText(playUrl);$("#copy").textContent="Copié ✓"}catch{prompt("Lien :",playUrl)}};
$("#out").onclick=async e=>{e.preventDefault();await fetch("/kicktest/logout",{method:"POST"});location.reload()};
api("config").then(r=>fill(r.cfg));</script>`;

const page = inner => '<!doctype html><html lang=fr><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta name=robots content=noindex><title>Kick · test</title><style>' + CSS + '</style></head><body><div class=w>' + inner + '</div></body></html>';

const _t = { runTest, runCatalog, runVods, runVod, send };
module.exports = function makeKick({ send, json }) {
  return async function kick(req, res, seg) {
    if (seg[0] !== 'kicktest') return false;
    res.removeHeader('Access-Control-Allow-Origin'); // jamais de CORS ouvert ici
    const sec = {
      'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:; media-src 'self' blob: https:; worker-src blob:; frame-ancestors 'none'",
    };
    const secure = /https/i.test(String(req.headers['x-forwarded-proto'] || '')) || !!req.socket.encrypted ? ' Secure;' : '';
    const ok = authed(req);
    if (seg.length === 1 && req.method === 'GET') {
      if (!pass()) return send(res, 200, 'text/html; charset=utf-8', page('<h1>Kick · test</h1><div class=card>Définis la variable <code>ADMIN_PASSWORD</code> (ou ouvre <a href="/admin" style="color:#9146ff">/admin</a> une fois) puis redémarre l\'addon.</div>'), sec), true;
      return send(res, 200, 'text/html; charset=utf-8', page(ok ? APP : LOGIN), sec), true;
    }
    if (seg.length === 2 && seg[1] === 'login' && req.method === 'POST') {
      const ip = store.ipOf(req); let input; try { input = JSON.parse(await body(req)); } catch { /* vide */ }
      const f = fails.get(ip) || { n: 0, t: Date.now() };
      if (Date.now() - f.t > 6e5) { f.n = 0; f.t = Date.now(); }
      if (f.n >= 8) return json(res, { ok: false, error: 'Trop d\'essais, réessaie dans quelques minutes.' }, sec), true;
      if (!pass() || !safeEq(input?.password || '', pass())) { f.n++; fails.set(ip, f); return json(res, { ok: false, error: 'Mot de passe incorrect.' }, sec), true; }
      fails.delete(ip);
      return json(res, { ok: true }, { ...sec, 'Set-Cookie': 'kadm=' + sig() + '; Path=/kicktest; HttpOnly;' + secure + ' SameSite=Strict; Max-Age=2592000' }), true;
    }
    if (seg.length === 2 && seg[1] === 'logout' && req.method === 'POST') return json(res, { ok: true }, { ...sec, 'Set-Cookie': 'kadm=; Path=/kicktest; HttpOnly; SameSite=Strict; Max-Age=0' }), true;
    if (seg[1] === 'api' && seg.length === 3) {
      if (!ok) return send(res, 401, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: 'Non connecté.' }), sec), true;
      if (seg[2] === 'config') {
        if (req.method === 'POST') {
          let input = {}; try { input = JSON.parse(await body(req)); } catch { return json(res, { ok: false, error: 'Requête invalide.' }, sec), true; }
          try {
            if (input.reset) await store.delKey('kickcfg');
            else {
              const o = await rawCfg(), n = { ua: input.ua, timeout: input.timeout, api: input.api, transport: input.transport, cid: String(input.cid ?? o.cid ?? '').slice(0, 80), csec: o.csec || '' };
              if (typeof input.csec === 'string' && input.csec.trim()) {
                if (!sealLib.available()) return json(res, { ok: false, error: 'Chiffrement indisponible : ajoute la variable SECRET pour enregistrer le secret.', cfg: publicCfg(await loadCfg()) }, sec), true;
                n.csec = sealLib.seal(input.csec.trim().slice(0, 200));
              }
              await store.setKey('kickcfg', JSON.stringify(n));
            }
          } catch { return json(res, { ok: false, error: 'Enregistrement impossible sur le serveur.' }, sec), true; }
        }
        return json(res, { ok: true, cfg: publicCfg(await loadCfg()) }, sec), true;
      }
      const q = new URL(req.url, 'http://x').searchParams;
      if (seg[2] === 'test' && req.method === 'GET') {
        const slug = String(q.get('slug') || '').trim().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
        if (!SLUG.test(slug)) return json(res, { ok: false, error: 'Pseudo Kick invalide.' }, sec), true;
        return json(res, { ok: true, ...(await runTest(slug, await loadCfg())) }, sec), true;
      }
      if (seg[2] === 'catalog' && req.method === 'GET') {
        const lang = /^[a-z]{2}$/.test(q.get('lang') || '') ? q.get('lang') : '', limit = Math.min(50, Math.max(1, parseInt(q.get('limit'), 10) || 24));
        return json(res, { ok: true, ...(await runCatalog({ lang, limit }, await loadCfg())) }, sec), true;
      }
      if (seg[2] === 'vods' && req.method === 'GET') {
        const slug = String(q.get('slug') || '').trim().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
        if (!SLUG.test(slug)) return json(res, { ok: false, error: 'Pseudo Kick invalide.' }, sec), true;
        return json(res, { ok: true, ...(await runVods(slug, await loadCfg())) }, sec), true;
      }
      if (seg[2] === 'vod' && req.method === 'GET') {
        const uuid = String(q.get('uuid') || '');
        if (!UUID.test(uuid)) return json(res, { ok: false, error: 'Identifiant de rediffusion invalide.' }, sec), true;
        return json(res, { ok: true, ...(await runVod(uuid, await loadCfg())) }, sec), true;
      }
    }
    return send(res, 404, 'text/plain; charset=utf-8', 'Introuvable', sec), true;
  };
};
module.exports._t = _t;
