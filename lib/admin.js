'use strict';
const crypto = require('crypto');
const store = require('./store');
const siteLib = require('./site');
const conf = require('./conf');
const { LATENCY } = require('./settings');
const { TOKEN_FORMAT } = require('./telegram-alerts');
const { alertsAdminCookie } = require('./alert-accounts');
const PASS = process.env.ADMIN_PASSWORD || '';
const sig = () => crypto.createHmac('sha256', PASS).update('twitch-admin-v1').digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOf = req => Object.fromEntries(String(req.headers.cookie || '').split(/;\s*/).map(c => c.split(/=(.*)/s).slice(0, 2)));
const authed = req => !!PASS && safeEq(cookieOf(req).adm || '', sig());
const body = (req, max = 1e4) => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > max) req.destroy(); }); req.on('end', () => r(b)); });
const fails = new Map(); // anti force brute : 8 essais / 10 min / adresse

async function telegramSettings(input, alerts) {
  const action = input?.action;
  const key = 'TELEGRAM_BOT_TOKEN';
  let username;
  if (action === 'save' || action === 'verify') {
    const token = String((action === 'save' ? input.token : process.env[key]) ?? '').trim();
    if (!token) return { error: action === 'save' ? 'Colle le jeton donné par BotFather.' : 'Aucun jeton Telegram enregistré.' };
    if (!TOKEN_FORMAT.test(token)) return { error: 'Format invalide. Copie le jeton complet donné par BotFather.' };
    try { username = await alerts.verifyTelegram(token); }
    catch (e) {
      if (e.code === 'TELEGRAM_WEBHOOK') return { error: 'Ce bot utilise déjà un webhook. Crée un bot dédié à TwitchIO dans BotFather.' };
      if ([401, 404].includes(e.statusCode)) return { error: 'Telegram a refusé ce jeton. Vérifie-le dans BotFather.' };
      return { error: 'Impossible de vérifier le bot auprès de Telegram. Réessaie dans quelques instants.' };
    }
    if (action === 'verify') {
      if (token !== process.env[key]) return { error: 'Le jeton a changé. Relance la vérification.' };
      return { ok: true, configured: true, username };
    }
    input = { values: { [key]: token } };
  } else if (action === 'clear') input = { clear: [key] };
  else return { error: 'Action Telegram inconnue.' };

  try {
    const result = await conf.save(input, 'alerts');
    if (!result.ok) return { error: result.errors[key] || 'Enregistrement impossible.' };
  } catch { return { error: 'Impossible d’enregistrer la configuration Telegram sur le serveur.' }; }
  return { ok: true, configured: action === 'save', username };
}

const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
module.exports = function admin({ adwatch, pwHash, send, json, relayReport, methodsReport, probe, segments, akeys, check, account, config, alerts, esport }) {
  return async function (req, res, seg) {
    if (seg[0] !== 'admin') return false;
    const ip = store.ipOf(req);
    const secure = {
      'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Frame-Options': 'DENY',
      // dashboard : ses scripts et styles, hls.js (cdnjs) pour le lecteur de test, polices Google ; le lecteur de test a besoin de joindre les flux en https
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    };
    const nm = escapeHtml((await siteLib.load()).name), page = h => h.replace(/\{\{NAME\}\}/g, () => nm);
    if (!PASS) return send(res, 200, 'text/html; charset=utf-8', page(PAGE_SETUP), secure), true;
    const adminSecret = cookieOf(req).adm_alerts;

    if (seg.length === 2 && seg[1] === 'login' && req.method === 'POST') {
      let input;
      try { input = JSON.parse(await body(req)); } catch { /* vide */ }
      if (typeof input?.name === 'string' && input.name.trim()) {
        const result = await alerts.adminLogin(input, ip);
        if (!result.ok) return json(res, result, secure), true;
        return json(res, { ok: true }, { ...secure, 'Set-Cookie': alertsAdminCookie(req, result.session) }), true;
      }
      const f = fails.get(ip) || { n: 0, t: Date.now() };
      if (Date.now() - f.t > 6e5) { f.n = 0; f.t = Date.now(); }
      if (f.n >= 8) return json(res, { ok: false, error: 'Trop d\'essais, réessaie dans quelques minutes.' }), true;
      const pw = input?.password || '';
      if (!safeEq(pw, PASS)) { f.n++; fails.set(ip, f); return json(res, { ok: false, error: 'Mot de passe incorrect.' }), true; }
      fails.delete(ip);
      return json(res, { ok: true }, { 'Set-Cookie': 'adm=' + sig() + '; Path=/admin; HttpOnly;' + (req.socket.encrypted || /https/i.test(String(req.headers['x-forwarded-proto'] || '')) ? ' Secure;' : '') + ' SameSite=Strict; Max-Age=2592000' }), true;
    }
    if (seg.length === 2 && seg[1] === 'logout') {
      await alerts.adminLogout(adminSecret);
      return send(res, 302, 'text/plain', '', { ...secure, Location: '/admin', 'Set-Cookie': ['adm=; Path=/admin; Max-Age=0', alertsAdminCookie(req, '')] }), true;
    }
    const owner = authed(req);
    const delegate = owner ? '' : alerts.adminOf(adminSecret);
    if (!owner && !delegate) return send(res, 200, 'text/html; charset=utf-8', page(PAGE_LOGIN), secure), true;

    if (!seg[1]) {
      const html = owner ? PAGE(esport.pages.admin) : page(PAGE_ALERTS()).replace('{{USERNAME}}', () => escapeHtml(delegate));
      return send(res, 200, 'text/html; charset=utf-8', html, secure), true;
    }
    if (seg[1] !== 'api') return send(res, 404, 'text/plain', 'Introuvable'), true;
    const alertUsers = seg.length === 4 && seg[2] === 'alerts' && seg[3] === 'users';
    if (!owner && !alertUsers) {
      return send(res, 403, 'application/json; charset=utf-8', JSON.stringify({ error: 'Accès réservé au propriétaire du dashboard.' }), secure), true;
    }
    const q = new URL(req.url, 'http://x').searchParams;
    try {
      if (seg[2] === 'esport' && seg.length === 4) {
        if (!['GET', 'POST'].includes(req.method)) return send(res, 405, 'text/plain', '', { ...secure, Allow: 'GET, POST' }), true;
        const input = req.method === 'POST' ? JSON.parse((await body(req, esport.adminBodyLimit)) || '{}') : undefined;
        return json(res, await esport.admin(seg[3], input), secure), true;
      }
      if (seg[2] === 'state') return json(res, { ...(await store.snapshot(Math.min(Number(q.get('n')) || 300, 500))), config: config(), ad: adwatch.summary(), now: Date.now(), up: process.uptime(), sys: { version: require('../package.json').version, mem_mb: Math.round(process.memoryUsage().rss / 1048576), region: require('os').hostname(), node: process.version } }), true;
      if (seg[2] === 'playback-logs' && req.method === 'GET') {
        const rows = store.playbackLogs({ search: q.get('search'), height: Number(q.get('height')) || 0, issues: q.get('issues') === '1' });
        return json(res, { rows, enabled: (await siteLib.load()).feat.logs }, secure), true;
      }
      if (seg[2] === 'alerts') {
        if (alertUsers && req.method === 'GET') return json(res, { users: alerts.usersOverview(), owner }, secure), true;
        const telegram = seg[3] === 'telegram';
        if (req.method === 'GET') return json(res, telegram ? { configured: !!process.env.TELEGRAM_BOT_TOKEN } : alerts.overview()), true;
        if (req.method === 'POST') {
          if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, 'text/plain', 'JSON attendu'), true;
          let input;
          try { input = JSON.parse(await body(req)); } catch { return json(res, { error: 'JSON invalide.' }), true; }
          if (alertUsers) {
            if (!owner && !alerts.adminOf(adminSecret)) {
              return send(res, 403, 'application/json; charset=utf-8', JSON.stringify({ error: 'Session administrateur expirée.' }), secure), true;
            }
            const result = await alerts.manageUsers(input, owner);
            if (result.ok) {
              store.log({ k: 'alertes', u: result.name, action: input.action, administrateur: delegate || 'Propriétaire' });
              await store.flush();
            }
            return json(res, result, secure), true;
          }
          return json(res, await (telegram ? telegramSettings(input, alerts) : alerts.configure(input))), true;
        }
        return send(res, 405, 'text/plain', 'Méthode non autorisée', { Allow: 'GET, POST' }), true;
      }
      if (seg[2] === 'check') {
        const as = String(q.get('as') || ''), snap = as ? await store.snapshot(1) : null, u = snap && snap.users.find(x => x.pseudo === as);
        return json(res, await check(String(q.get('channel') || '').toLowerCase().replace(/^@/, ''), q.get('hevc') === '1' ? { ...(u && u.cfg || {}), hevc: true } : u && u.cfg, as)), true;
      }
      if (seg[2] === 'ownerbase') return json(res, { sealed: await account.sealed() }), true;
      if (seg[2] === 'account') {
        if (req.method === 'POST' && seg[3] === 'start') return json(res, await account.deviceStart(req)), true;
        if (req.method === 'POST' && seg[3] === 'poll') return json(res, await account.devicePoll(req)), true;
        if (req.method === 'POST') { const b = JSON.parse((await body(req)) || '{}'); return json(res, seg[3] === 'unlink' ? await account.unlink() : await account.link(b.token)), true; }
        return json(res, await account.status(String(q.get('channel') || 'twitch').toLowerCase())), true;
      }
      if (seg[2] === 'export') {
        const rows = (await store.snapshot(500)).logs, fmt = q.get('fmt') === 'json' ? 'json' : 'csv';
        if (fmt === 'json') return send(res, 200, 'application/json', JSON.stringify(rows, null, 1), { 'Content-Disposition': 'attachment; filename="journal-twitch.json"', ...secure }), true;
        const cols = ['date', 'niveau', 'contexte', 'utilisateur', 'appareil', 'chaine', 'details'], esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
        const csv = [cols.join(',')].concat(rows.map(l => { const { t, lvl, k, u, appareil, ch, dev, ...r } = l; return [new Date(t).toISOString(), lvl, k, u, appareil, ch, JSON.stringify(r)].map(esc).join(','); })).join('\n');
        return send(res, 200, 'text/csv; charset=utf-8', '\ufeff' + csv, { 'Content-Disposition': 'attachment; filename="journal-twitch.csv"', ...secure }), true;
      }
      if (seg[2] === 'profiles') { // profils enregistrés, identifiés dans le dashboard par leur référence courte
        const refOf = id => crypto.createHash('sha256').update('ref|' + id).digest('hex').slice(0, 10);
        if (req.method === 'POST') {
          const b = JSON.parse((await body(req)) || '{}'), id = (await store.profIds()).find(i => refOf(i) === b.ref);
          if (!id) return json(res, { ok: false, error: 'Profil introuvable' }), true;
          const raw = store.peek('p:' + id);
          if (!raw) return json(res, { ok: false, error: 'Profil introuvable' }), true;
          const p = JSON.parse(raw);
          if (b.action === 'latency') {
            if (!LATENCY.includes(b.latency)) return json(res, { ok: false, error: 'Mode de latence invalide.' }), true;
            if ((p.cfg?.latency ?? 'auto') === b.latency) return json(res, { ok: true, latency: b.latency, maj: p.maj || 0 }), true;
            const maj = Date.now();
            await store.setKey('p:' + id, JSON.stringify({ ...p, cfg: { ...p.cfg, latency: b.latency }, maj }));
            store.log({ k: 'config', u: p.pseudo, niveau: 'INFO', action: 'latence modifiée par l’administrateur' });
            return json(res, { ok: true, latency: b.latency, maj }), true;
          }
          if (!['delete', 'reset'].includes(b.action)) return json(res, { ok: false, error: 'Action de profil invalide.' }), true;
          if (b.action === 'delete') { await store.delKey('p:' + id); store.log({ k: 'config', u: p.pseudo, niveau: 'INFO', action: 'profil supprimé par l\'administrateur' }); }
          else {
            // code de réinitialisation à usage unique (valable 24 h, affiché une seule fois ici) : la personne le tape à la place du mot de passe puis en choisit un nouveau.
            // Tant qu'il n'est pas utilisé, le profil reste fermé : avoir le lien d'installation ne suffit plus pour prendre la main.
            const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', rb = crypto.randomBytes(12); let code = ''; for (let i = 0; i < 12; i++) code += A[rb[i] % A.length];
            await store.setKey('p:' + id, JSON.stringify({ ...p, pw: '', reset: { h: pwHash(code), exp: Date.now() + 864e5 } }));
            store.log({ k: 'config', u: p.pseudo, niveau: 'INFO', action: 'mot de passe réinitialisé par l\'administrateur (code à usage unique créé)' });
            await store.flush();
            return json(res, { ok: true, code: code.match(/.{4}/g).join('-'), pseudo: p.pseudo }), true;
          }
          await store.flush();
          return json(res, { ok: true }), true;
        }
        const rows = [];
        for (const id of await store.profIds()) {
          try {
            const p = JSON.parse(await store.getKey('p:' + id)), cfg = p.cfg || {};
            const latency = LATENCY.includes(cfg.latency) ? cfg.latency : 'auto';
            rows.push({ ref: refOf(id), pseudo: p.pseudo, device: cfg.device || '', pw: !!p.pw, compte: !!cfg.tok, hevc: !!cfg.hevc, pc: !!cfg.pc, latency, maj: p.maj || 0 });
          } catch { /* profil disparu ou illisible */ }
        }
        return json(res, { profils: rows.sort((x, y) => y.maj - x.maj) }), true;
      }
      if (seg[2] === 'site') { // réglages de la page /config : nom, logo, couleur, textes, accès
        if (seg[3] === 'logo' && req.method === 'POST') { const b = JSON.parse((await body(req, 450000)) || '{}'); return json(res, await siteLib.setLogo(b.data)), true; }
        if (req.method === 'POST') { const b = JSON.parse((await body(req)) || '{}'); return json(res, { ok: true, site: await siteLib.save(b) }), true; }
        return json(res, await siteLib.load(true)), true;
      }
      if (seg[2] === 'env') { // configuration du serveur (remplace le .env, sauf ADMIN_PASSWORD et SECRET)
        if (req.method === 'POST') { const b = JSON.parse((await body(req, 30000)) || '{}'); return json(res, await conf.save(b)), true; }
        return json(res, conf.view()), true;
      }
      if (seg[2] === 'adwatch') return json(res, req.method === 'POST' ? await adwatch.act(JSON.parse((await body(req)) || '{}')) : adwatch.view()), true; // onglet Pub : veille des pubs
      if (seg[2] === 'relays') return json(res, await relayReport(String(q.get('channel') || '').toLowerCase())), true;
      if (seg[2] === 'methods') return json(res, await methodsReport(String(q.get('channel') || '').toLowerCase())), true;
      if (seg[2] === 'probe') return json(res, await probe(String(q.get('channel') || '').toLowerCase())), true;
      if (seg[2] === 'segments') return json(res, await segments()), true;
      if (seg[2] === 'akeys') return json(res, req.method === 'POST' ? await akeys.act(JSON.parse((await body(req)) || '{}')) : await akeys.view()), true;
      if (seg[2] === 'reset' && req.method === 'POST') { await store.reset(q.get('what') === 'logs' ? 'logs' : 'all'); return json(res, { ok: true }), true; }
    } catch (e) { return json(res, { error: e.message }), true; }
    return json(res, { error: 'inconnu' }), true;
  };
};

const CSS = `:root{--bg:#0e0e10;--p:#18181b;--p2:#1f1f23;--b:#2d2d33;--t:#efeff1;--m:#a1a1aa;--a:#9147ff;--ok:#22c55e;--ko:#ef4444;--w:#f59e0b}
*{box-sizing:border-box}html{color-scheme:dark}body{margin:0;background:var(--bg);color:var(--t);font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:var(--a)}h1,h2,h3{margin:0}.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}`;

const PAGE_SETUP = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>{{NAME}} · Admin</title><link rel=icon type=image/png href=/logo.png><style>${CSS}
body{display:grid;place-items:center;min-height:100vh;padding:16px}.c{max-width:480px;background:var(--p);border:1px solid var(--b);border-radius:12px;padding:24px}code{background:var(--p2);padding:2px 6px;border-radius:4px}</style>
<div class=c><h2 style="display:flex;align-items:center;gap:10px"><img src=/logo.png width=34 height=34 alt="" style="border-radius:10px">{{NAME}} · non activé</h2><p style="color:var(--m)">Ajoute <code>ADMIN_PASSWORD=ton mot de passe</code> dans le fichier <code>.env</code> (à côté de index.js), puis redémarre l'addon. Choisis un mot de passe long.</p></div>`;

const PAGE_LOGIN = `<!doctype html><html lang=fr><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Connexion · {{NAME}}</title><link rel=icon type=image/png href=/logo.png><style>${CSS}
body{display:grid;place-items:center;min-height:100vh;padding:16px}form{width:100%;max-width:340px;background:var(--p);border:1px solid var(--b);border-radius:12px;padding:24px;display:grid;gap:14px}
input,button{width:100%;font:inherit;padding:10px 12px;border-radius:8px;border:1px solid var(--b);background:var(--p2);color:var(--t)}
label{display:grid;gap:5px}small{color:var(--m)}button{background:#7135d1;border-color:#8c54e8;font-weight:600;cursor:pointer}#e{color:#ff9d9d;font-size:13px}#e:empty{display:none}</style>
<form id=f><h2 style="display:flex;align-items:center;gap:10px"><img src=/logo.png width=34 height=34 alt="" style="border-radius:10px">{{NAME}} · Admin</h2>
<label>Pseudo <input id=adminName autocomplete=username maxlength=24 aria-describedby=adminHint><small id=adminHint>Administrateur Alertes : saisis ton pseudo. Propriétaire du dashboard : laisse ce champ vide.</small></label>
<label>Mot de passe <input id=pw type=password autocomplete=current-password required></label>
<button>Se connecter</button><div id=e role=alert></div></form>
<script>
const form=document.getElementById('f'), notice=document.getElementById('e');
form.onsubmit=async event=>{
 event.preventDefault();
 try {
  const response=await fetch('/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:document.getElementById('adminName').value,password:document.getElementById('pw').value})});
  const result=await response.json();
  if(result.ok) location.assign('/admin');
  else notice.textContent=result.error;
 }catch{notice.textContent='Connexion impossible. Réessaie dans quelques instants.'}
};
</script></html>`;

const fs = require('fs'), path = require('path');
let PAGE_CACHE, PAGE_ALERTS_CACHE;
const pg = n => fs.readFileSync(path.join(__dirname, 'pages', n), 'utf8');
const alertUsersPage = html => html.replace('{{ALERT_USERS}}', () => pg('admin-alert-users.html')).replace('/*{{ALERT_USERS_JS}}*/', () => pg('admin-alert-users.js'));
const PAGE = addEsport => PAGE_CACHE ||= addEsport(alertUsersPage(pg('admin.html').replace('/*{{ANNCSS}}*/', () => pg('ann.css')).replace('/*{{ANNJS}}*/', () => pg('ann.js'))));
const PAGE_ALERTS = () => PAGE_ALERTS_CACHE ||= alertUsersPage(pg('admin-alerts.html'));
