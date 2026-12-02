'use strict';
// Kick (phase de test) : /kicktest, une page protégée par le mot de passe du dashboard (ADMIN_PASSWORD).
// Elle vérifie, depuis CE serveur, la chaîne Kick suivante : API du site -> liste HLS -> qualités -> segments (Content-Length).
// Méthode NON officielle (API interne de kick.com), comme pour Twitch : elle peut cesser de fonctionner, ou être bloquée par Cloudflare.
const crypto = require('crypto');
const store = require('./store');

const HOSTS = /(^|\.)(kick\.com|live-video\.net|amazonaws\.com|cloudfront\.net|ivs\.rocks)$/i; // seuls hôtes contactés (pas de relais ouvert)
const SLUG = /^[A-Za-z0-9_-]{1,40}$/;
const DEFAULTS = { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', timeout: 8000, api: 'v2' };
const pass = () => process.env.ADMIN_PASSWORD || '';
const sig = () => crypto.createHmac('sha256', pass()).update('twitch-kick-v1').digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOf = req => Object.fromEntries(String(req.headers.cookie || '').split(/;\s*/).map(c => c.split(/=(.*)/s).slice(0, 2)));
const authed = req => !!pass() && safeEq(cookieOf(req).kadm || '', sig());
const body = (req, max = 1e4) => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > max) req.destroy(); }); req.on('end', () => r(b)); });
const fails = new Map(); // 8 essais / 10 min / adresse
const okHost = u => { try { const x = new URL(u); return x.protocol === 'https:' && HOSTS.test(x.hostname); } catch { return false; } };

async function loadCfg() {
  let o = {}; try { o = JSON.parse((await store.getKey('kickcfg')) || '{}'); } catch { /* défauts */ }
  const t = Number(o.timeout);
  return {
    ua: typeof o.ua === 'string' && o.ua.trim() ? o.ua.trim().slice(0, 300).replace(/[\r\n]/g, ' ') : DEFAULTS.ua,
    timeout: Number.isFinite(t) ? Math.min(30000, Math.max(2000, Math.round(t))) : DEFAULTS.timeout,
    api: o.api === 'v1' ? 'v1' : 'v2',
  };
}

// requêtes sortantes
const headers = (cfg, extra) => ({ 'User-Agent': cfg.ua, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8', Referer: 'https://kick.com/', ...extra });
async function getText(url, cfg, extra) {
  const t = Date.now(), ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), cfg.timeout);
  try { const r = await fetch(url, { headers: headers(cfg, extra), signal: ctl.signal }); return { status: r.status, headers: r.headers, body: await r.text(), ms: Date.now() - t }; }
  catch (e) { return { err: e.name === 'AbortError' ? 'délai dépassé (' + cfg.timeout + ' ms)' : ((e.cause && e.cause.code) || e.message), ms: Date.now() - t }; }
  finally { clearTimeout(tm); }
}
async function getHead(url, cfg) { // en-têtes d'un segment, sans le télécharger
  const t = Date.now(), ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), cfg.timeout);
  try { const r = await fetch(url, { headers: headers(cfg), signal: ctl.signal }); try { await r.body?.cancel(); } catch { /* ok */ } return { status: r.status, headers: r.headers, ms: Date.now() - t }; }
  catch (e) { return { err: e.name === 'AbortError' ? 'délai dépassé (' + cfg.timeout + ' ms)' : ((e.cause && e.cause.code) || e.message), ms: Date.now() - t }; }
  finally { clearTimeout(tm); }
}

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

const why = (c) => {
  const cf = /cloudflare/i.test(c.headers.get('server') || '') || c.headers.get('cf-mitigated');
  return (cf ? ' Réponse Cloudflare : l\'adresse IP du serveur est probablement bloquée. Essaie un autre User-Agent (réglages ci-dessous), l\'autre version de l\'API, ou un autre hébergement.' : '');
};

async function runTest(slug, cfg) {
  const out = { slug, steps: [], variants: [], info: null, playUrl: null };
  const add = (id, label, ok, detail, ms) => out.steps.push({ id, label, ok, detail: String(detail || ''), ms: ms ?? null });
  const c = await getText('https://kick.com/api/' + cfg.api + '/channels/' + encodeURIComponent(slug), cfg, { Accept: 'application/json' });
  if (c.err) { add('chan', 'Chaîne Kick (API ' + cfg.api + ')', false, 'Échec réseau : ' + c.err, c.ms); return out; }
  let j = null; try { j = JSON.parse(c.body); } catch { /* pas du JSON */ }
  if (c.status === 404) { add('chan', 'Chaîne Kick (API ' + cfg.api + ')', false, 'Chaîne introuvable (404). Vérifie le pseudo.', c.ms); return out; }
  if (!j || c.status >= 400) { add('chan', 'Chaîne Kick (API ' + cfg.api + ')', false, 'HTTP ' + c.status + (j ? '' : ', réponse qui n\'est pas du JSON') + '.' + why(c), c.ms); return out; }
  const ls = j.livestream && typeof j.livestream === 'object' ? j.livestream : null;
  out.info = {
    user: (j.user && j.user.username) || j.slug || slug, live: !!ls,
    title: ls ? String(ls.session_title || '') : '', viewers: ls ? (ls.viewer_count ?? ls.viewers ?? null) : null,
    category: ls && Array.isArray(ls.categories) && ls.categories[0] ? String(ls.categories[0].name || '') : '', followers: j.followers_count ?? j.followersCount ?? null,
  };
  add('chan', 'Chaîne Kick (API ' + cfg.api + ')', true, 'HTTP ' + c.status + ' · ' + out.info.user, c.ms);
  if (!ls) { add('live', 'Live en cours', 'warn', 'Chaîne hors ligne : choisis une chaîne en direct pour tester le flux.'); return out; }
  add('live', 'Live en cours', true, (out.info.viewers != null ? out.info.viewers + ' spectateurs · ' : '') + (out.info.category || 'sans catégorie'));
  const pb = typeof j.playback_url === 'string' ? j.playback_url : '';
  if (!pb) { add('master', 'Adresse du flux (playback_url)', false, 'Absente de la réponse de l\'API ' + cfg.api + '. Essaie l\'autre version.'); return out; }
  if (!okHost(pb)) { add('master', 'Adresse du flux (playback_url)', false, 'Hôte inattendu, non contacté : ' + (() => { try { return new URL(pb).hostname; } catch { return 'adresse invalide'; } })()); return out; }
  out.playUrl = pb;
  const m = await getText(pb, cfg);
  if (m.err) { add('master', 'Liste HLS principale', false, 'Échec réseau : ' + m.err, m.ms); return out; }
  if (m.status >= 400 || !m.body.startsWith('#EXTM3U')) { add('master', 'Liste HLS principale', false, 'HTTP ' + m.status + ' (liste invalide).' + (m.status === 403 ? ' Le jeton du flux est refusé.' : ''), m.ms); return out; }
  const vs = parseMaster(m.body, pb); out.variants = vs.map(({ url, ...r }) => r);
  if (!vs.length) { add('master', 'Liste HLS principale', false, 'Aucune qualité trouvée dans la liste.', m.ms); return out; }
  add('master', 'Liste HLS principale', true, vs.length + ' qualités : ' + vs.map(x => (x.h ? x.h + 'p' + (x.fps > 30 ? x.fps : '') : 'audio')).join(', '), m.ms);
  const top = vs.find(x => x.h) || vs[0];
  if (!okHost(top.url)) { add('media', 'Liste d\'une qualité', false, 'Hôte inattendu, non contacté.'); return out; }
  const p = await getText(top.url, cfg);
  if (p.err || p.status >= 400 || !p.body.startsWith('#EXTM3U')) { add('media', 'Liste d\'une qualité (' + (top.h || '?') + 'p)', false, p.err || 'HTTP ' + p.status, p.ms); return out; }
  const segs = p.body.split(/\r?\n/).filter(l => l && !l.startsWith('#'));
  const td = /#EXT-X-TARGETDURATION:(\d+)/.exec(p.body);
  add('media', 'Liste d\'une qualité (' + (top.h || '?') + 'p)', segs.length > 0, segs.length + ' segments' + (td ? ' · durée cible ' + td[1] + ' s' : '') + (/#EXT-X-ENDLIST/.test(p.body) ? ' · ⚠ ENDLIST présent' : ''), p.ms);
  if (!segs.length) return out;
  let su; try { su = new URL(segs[segs.length - 1], top.url).href; } catch { return out; }
  if (!okHost(su)) { add('seg', 'Segment vidéo', false, 'Hôte inattendu, non contacté.'); return out; }
  const s = await getHead(su, cfg);
  if (s.err || s.status >= 400) { add('seg', 'Segment vidéo', false, s.err || 'HTTP ' + s.status, s.ms); return out; }
  const len = s.headers.get('content-length'), te = s.headers.get('transfer-encoding');
  if (len) add('seg', 'Segment vidéo (Content-Length)', true, 'Taille annoncée : ' + Math.round(len / 1024) + ' Ko. Stremio PC (mpv/ffmpeg) ne devrait pas boucler.', s.ms);
  else add('seg', 'Segment vidéo (Content-Length)', 'warn', 'Segment envoyé sans taille' + (te ? ' (' + te + ')' : '') + ' : mpv/ffmpeg peuvent recharger le flux en boucle. Il faudra passer les segments par le Worker ou l\'addon, comme pour Twitch.', s.ms);
  return out;
}

const CSS = ':root{color-scheme:dark;--bg:#0e0e10;--c:#18181b;--b:#2a2a30;--t:#efeff1;--m:#adadb8;--a:#9146ff;--ok:#2fd27a;--w:#f5a524;--ko:#ff5c5c}*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--t);padding:24px 16px}.w{max-width:760px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0 0 12px}p.s{color:var(--m);margin:0 0 20px}.card{background:var(--c);border:1px solid var(--b);border-radius:12px;padding:18px;margin-bottom:16px}label{display:block;color:var(--m);font-size:13px;margin:10px 0 4px}input,select{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--b);background:#0e0e10;color:var(--t);font:inherit}.r{display:flex;gap:8px}.r>*{flex:1}.r>button{flex:0 0 auto}button{padding:10px 16px;border:0;border-radius:8px;background:var(--a);color:#fff;font:inherit;font-weight:600;cursor:pointer}button.g{background:#2a2a30}button:disabled{opacity:.5;cursor:wait}.st{display:flex;gap:10px;padding:8px 0;border-top:1px solid var(--b)}.st:first-child{border-top:0}.i{width:22px;flex:none;text-align:center}.ok{color:var(--ok)}.warn{color:var(--w)}.ko{color:var(--ko)}.d{color:var(--m);font-size:13px;word-break:break-word}.ms{margin-left:auto;color:var(--m);font-size:12px;white-space:nowrap}table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:5px 8px;text-align:left;border-top:1px solid var(--b)}video{width:100%;border-radius:8px;background:#000;margin-top:10px}.n{color:var(--m);font-size:12px;margin-top:8px}';

const LOGIN = '<h1>Kick · test</h1><p class=s>Même mot de passe que le dashboard <code>/admin</code>.</p><div class=card><label>Mot de passe</label><div class=r><input id=pw type=password autocomplete=current-password><button id=go>Entrer</button></div><div id=err class="d ko"></div></div>' +
  '<script>const $=s=>document.querySelector(s);async function go(){const r=await fetch("/kicktest/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("#pw").value})}).then(r=>r.json()).catch(()=>({ok:false,error:"Serveur injoignable."}));if(r.ok)location.reload();else $("#err").textContent=r.error||"Erreur."}$("#go").onclick=go;$("#pw").onkeydown=e=>{if(e.key==="Enter")go()}</script>';

const APP = '<h1>Kick · test</h1><p class=s>Vérifie, depuis ce serveur, la chaîne : API Kick → liste HLS → qualités → segments. Méthode non officielle.</p>' +
  '<div class=card><h2>Tester une chaîne</h2><label>Pseudo Kick (en direct de préférence)</label><div class=r><input id=slug placeholder="ex : xqc" autocapitalize=off spellcheck=false><button id=run>Tester</button></div><div id=res></div></div>' +
  '<div class=card id=pl hidden><h2>Qualités</h2><table id=vt></table><div class=r style="margin-top:12px"><button class=g id=play>Lire dans le navigateur</button><button class=g id=copy>Copier le lien m3u8</button></div><video id=vid controls playsinline hidden></video><div class=n>Le lien du flux est signé : c\'est un secret, ne le partage pas.</div></div>' +
  '<div class=card><h2>Réglages du test</h2><label>User-Agent envoyé à Kick</label><input id=ua><div class=r><div><label>Délai (ms)</label><input id=to type=number min=2000 max=30000 step=500></div><div><label>API du site</label><select id=api><option value=v2>v2 (recommandée)</option><option value=v1>v1 (repli)</option></select></div></div><div class=r style="margin-top:14px"><button id=save>Enregistrer</button><button class=g id=rst>Valeurs par défaut</button></div><div id=cm class="d" style="margin-top:8px"></div></div>' +
  '<div class=n><a href="/admin" style="color:var(--m)">← Dashboard</a> · <a href="#" id=out style="color:var(--m)">Se déconnecter</a></div>' +
  '<script src="https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.13/hls.min.js"></script><script>' +
  'const $=s=>document.querySelector(s);let playUrl="";' +
  'const api=(p,o)=>fetch("/kicktest/api/"+p,o).then(r=>r.json()).catch(()=>({ok:false,error:"Serveur injoignable."}));' +
  'const mk=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};' +
  'async function cfg(){const c=await api("config");if(c.cfg){$("#ua").value=c.cfg.ua;$("#to").value=c.cfg.timeout;$("#api").value=c.cfg.api}}' +
  'async function post(a){const r=await api("config",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(a)});if(r.cfg){$("#ua").value=r.cfg.ua;$("#to").value=r.cfg.timeout;$("#api").value=r.cfg.api}$("#cm").textContent=r.ok?"Enregistré.":(r.error||"Erreur.")}' +
  '$("#save").onclick=()=>post({ua:$("#ua").value,timeout:+$("#to").value,api:$("#api").value});$("#rst").onclick=()=>post({reset:true});' +
  '$("#run").onclick=async()=>{const b=$("#run"),R=$("#res");const s=$("#slug").value.trim();if(!s)return;b.disabled=true;R.replaceChildren(mk("div","d","Test en cours…"));$("#pl").hidden=true;playUrl="";' +
  'const r=await api("test?slug="+encodeURIComponent(s));b.disabled=false;R.replaceChildren();if(r.error&&!r.steps){R.append(mk("div","d ko",r.error));return}' +
  'if(r.info&&r.info.live){const i=r.info;R.append(mk("div","d",(i.title||"")+(i.viewers!=null?" · "+i.viewers+" spectateurs":"")+(i.followers!=null?" · "+i.followers+" abonnés":"")))}' +
  'for(const t of r.steps){const e=mk("div","st");const k=t.ok===true?"ok":t.ok==="warn"?"warn":"ko";e.append(mk("div","i "+k,t.ok===true?"✓":t.ok==="warn"?"!":"✕"));const m=mk("div");m.append(mk("div","",t.label),mk("div","d",t.detail));e.append(m);if(t.ms!=null)e.append(mk("div","ms",t.ms+" ms"));R.append(e)}' +
  'if(r.variants&&r.variants.length){const T=$("#vt");T.replaceChildren();const h=mk("tr");for(const x of ["Qualité","i/s","Débit","Codec"])h.append(mk("th","",x));T.append(h);for(const v of r.variants){const tr=mk("tr");tr.append(mk("td","",v.h?v.h+"p":"audio"),mk("td","",v.fps||""),mk("td","",(v.bw/1e6).toFixed(1)+" Mb/s"),mk("td","",v.codec));T.append(tr)}playUrl=r.playUrl||"";$("#pl").hidden=false;$("#vid").hidden=true}};' +
  '$("#slug").onkeydown=e=>{if(e.key==="Enter")$("#run").click()};' +
  '$("#play").onclick=()=>{if(!playUrl)return;const v=$("#vid");v.hidden=false;if(window.Hls&&Hls.isSupported()){if(window._h)window._h.destroy();window._h=new Hls();window._h.loadSource(playUrl);window._h.attachMedia(v)}else v.src=playUrl;v.play().catch(()=>{})};' +
  '$("#copy").onclick=async()=>{try{await navigator.clipboard.writeText(playUrl);$("#copy").textContent="Copié ✓"}catch{prompt("Lien :",playUrl)}};' +
  '$("#out").onclick=async e=>{e.preventDefault();await fetch("/kicktest/logout",{method:"POST"});location.reload()};cfg();</script>';

const page = inner => '<!doctype html><html lang=fr><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta name=robots content=noindex><title>Kick · test</title><style>' + CSS + '</style></head><body><div class=w>' + inner + '</div></body></html>';

module.exports = function makeKick({ send, json }) {
  return async function kick(req, res, seg) {
    if (seg[0] !== 'kicktest') return false;
    res.removeHeader('Access-Control-Allow-Origin'); // jamais de CORS ouvert ici
    const sec = {
      'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https:; media-src 'self' blob: https:; worker-src blob:; frame-ancestors 'none'",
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
          try { if (input.reset) await store.delKey('kickcfg'); else await store.setKey('kickcfg', JSON.stringify({ ua: input.ua, timeout: input.timeout, api: input.api })); }
          catch { return json(res, { ok: false, error: 'Enregistrement impossible sur le serveur.' }, sec), true; }
        }
        return json(res, { ok: true, cfg: await loadCfg() }, sec), true;
      }
      if (seg[2] === 'test' && req.method === 'GET') {
        const slug = String(new URL(req.url, 'http://x').searchParams.get('slug') || '').trim().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
        if (!SLUG.test(slug)) return json(res, { ok: false, error: 'Pseudo Kick invalide.' }, sec), true;
        return json(res, { ok: true, ...(await runTest(slug, await loadCfg())) }, sec), true;
      }
    }
    return send(res, 404, 'text/plain; charset=utf-8', 'Introuvable', sec), true;
  };
};
