'use strict';
// Secours « Swap » sur le modèle de XtraPlus 0.2.13 (TvAdblockBackupPolicy) : lecteurs Twitch directs essayés un par un,
// avec le compte puis sans, relais régionaux en tout dernier, mémoire du dernier gagnant pendant 15 minutes.
const WINNER_TTL = 15 * 60 * 1000;
const DIRECT_TIMEOUT = 3000, PROXY_TIMEOUT = 5000, DEADLINE = 45000;

// [plateforme, lecteur, application, essayé aussi avec le compte]
const PROFILES = [
  ['ps4', 'site', 'web', true], ['android', 'site', 'android', true], ['web', 'frontpage', 'web', true], ['web', 'site', 'web', true],
  ['ios', 'site', 'web', true], ['ps5', 'site', 'web', true], ['android', 'mobile_feed', 'android', true], ['android', 'autoplay', 'android', true],
  ['android', 'autoplay', 'tv', false], ['android', 'picture-by-picture', 'android', false],
  ['web', 'channel_home_live', 'web', false], ['web', 'dashboard', 'web', false], ['web', 'mobile_web', 'web', false],
  ['web', 'picture-by-picture', 'web', false], ['web', 'embed', 'web', false], ['web', 'popout', 'web', false], ['web', 'thunderdome', 'web', false],
].map(([platform, type, app, paired]) => ({ platform, type, app, paired, label: platform + '/' + type + (app === 'tv' ? ' [tv]' : ''), key: [platform, type, app].join('/') }));

const region = url => {
  let host = '';
  try { host = new URL(url.replace('{channel}', 'x')).hostname; } catch { return 0; }
  return /^(lb-)?eu\d*[.-]|^lb-eu|nadeko/.test(host) ? 0 : /^(lb-)?na\./.test(host) || host.startsWith('lb-na') ? 1 : host.startsWith('as.') || host.startsWith('lb-as') ? 2 : host.startsWith('lb-sa') ? 3 : 0;
};
const family = url => { try { return new URL(url.replace('{channel}', 'x')).hostname.split('.').slice(-2).join('.'); } catch { return url; } };

// Europe d'abord, puis en alternant les fournisseurs pour qu'une panne de l'un ne bloque pas tout.
function orderProxies(list) {
  const buckets = new Map();
  for (const p of list.map((p, i) => ({ p, i })).sort((a, b) => region(a.p.url) - region(b.p.url) || a.i - b.i)) {
    const f = family(p.p.url);
    if (!buckets.has(f)) buckets.set(f, []);
    buckets.get(f).push(p.p);
  }
  const out = [], rows = [...buckets.values()];
  while (rows.some(r => r.length)) for (const r of rows) if (r.length) out.push(r.shift());
  return out;
}

// hasAuth(profil) : le jeton du compte fonctionne-t-il avec cette application ?
function candidates(proxies, hasAuth, winner) {
  const list = [];
  for (const p of PROFILES) {
    if (p.paired && hasAuth(p)) list.push({ ...p, auth: true, key: p.key + ':compte' });
    list.push({ ...p, auth: false });
  }
  for (const px of orderProxies(proxies)) list.push({ proxy: px, label: px.name, key: 'proxy:' + px.name });
  const i = winner ? list.findIndex(c => c.key === winner) : -1;
  if (i > 0) { const [w] = list.splice(i, 1); list.splice(w.proxy ? 1 : 0, 0, w); }
  return list;
}

function createSwap({ timeouts = { direct: DIRECT_TIMEOUT, proxy: PROXY_TIMEOUT }, now = Date.now } = {}) {
  let winner = null;
  const running = new Map();
  async function limited(run, ms) {
    const ctl = new AbortController();
    let timer;
    try {
      return await Promise.race([run(ctl.signal), new Promise((_, reject) => { timer = setTimeout(reject, ms, new Error('délai dépassé')); })]);
    } finally { clearTimeout(timer); ctl.abort(); }
  }
  async function search(proxies, hasAuth, probe) {
    const end = now() + DEADLINE;
    const won = winner && winner.exp > now() ? winner.key : null;
    for (const c of candidates(proxies, hasAuth, won)) {
      if (now() >= end) break;
      try {
        const value = await limited(signal => probe(c, signal), c.proxy ? timeouts.proxy : timeouts.direct);
        winner = { key: c.key, exp: now() + WINNER_TTL };
        return { candidate: c, value };
      } catch { /* candidat suivant */ }
    }
    return null;
  }
  // La recherche continue en arrière-plan : le lecteur attend au plus « wait » ms, puis retrouve le résultat au rafraîchissement suivant.
  async function find(key, wait, proxies, hasAuth, probe) {
    let p = running.get(key);
    if (!p) {
      p = search(proxies, hasAuth, probe);
      running.set(key, p);
      const forget = () => setTimeout(() => { if (running.get(key) === p) running.delete(key); }, 4000).unref?.();
      p.then(forget, forget);
    }
    let timer;
    try { return await Promise.race([p, new Promise(resolve => { timer = setTimeout(resolve, wait, null); })]); }
    finally { clearTimeout(timer); }
  }
  return { find };
}

module.exports = { createSwap, candidates, orderProxies, PROFILES };
