'use strict';
// Réglages personnels, stockés dans l'adresse d'installation : /c/<pseudo>/<réglages>/manifest.json
// Aucun compte ni base de données : l'adresse EST la configuration (le pseudo sert à retrouver la personne dans le journal).
const fmtLib = require('./format');
const PSEUDO_RE = /^[a-z0-9_]{2,20}$/;
// seg : qui télécharge les morceaux vidéo ? auto (l'addon décide), direct (ton appareil, chez Twitch), worker (serveur externe Cloudflare), addon (le serveur de l'addon)
// le choix « seg » n'existe que pour le mode ordinateur (pc) : sans lui, retour à « auto »
const SEGS = ['auto', 'direct', 'worker', 'addon'];
const AD_MODES = {
  shadow: { label: 'Swap+ (Shadow HLS)', cap: 1080, detail: 'Secours Twitch en priorité, puis proxys si nécessaire.' },
  swap: { label: 'Swap / VAFT', cap: 0, detail: 'Qualité native jusqu’au 4K. Bascule pendant les pubs si un flux compatible est disponible.' },
  vod: { label: 'Adblock VOD en direct', cap: 1440, detail: 'Lit la rediffusion accessible du live avec environ 30 secondes de retard.' },
  proxy: { label: 'Proxys HLS & Réseau', cap: 1080, detail: 'Utilise les relais configurés en priorité, puis le flux Twitch.' },
  direct: { label: 'Désactivé (Direct Twitch)', cap: 0, detail: 'Lit le flux Twitch sans blocage publicitaire.' },
};
const DEFAULTS = { tok: '', cap: 0, fps60: true, adMode: 'shadow', relay: true, hevc: false, fixed: 3, audio: false, pc: false, vod: false, seg: 'auto', akey: '', device: '', fmt: fmtLib.DEFAULT };
const CAPS = [0, 2160, 1440, 1080, 720, 480, 360];

const cleanPseudo = p => String(p || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_]/g, '').slice(0, 20);
const cleanDevice = d => String(d || '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 24);

function normalize(o = {}) {
  const c = { ...DEFAULTS };
  if (CAPS.includes(Number(o.cap))) c.cap = Number(o.cap);
  if (typeof o.fps60 === 'boolean') c.fps60 = o.fps60;
  if (typeof o.hevc === 'boolean') c.hevc = o.hevc;
  // Les anciens profils HEVC retrouvent la qualité native. Les anciens profils VOD gardent leur réglage de repli.
  c.adMode = typeof o.adMode === 'string' && Object.hasOwn(AD_MODES, o.adMode) ? o.adMode : o.vod === true ? 'vod' : o.relay === false ? 'direct' : c.hevc ? 'swap' : 'shadow';
  c.vod = c.adMode === 'vod';
  c.relay = c.adMode !== 'direct' && (!c.vod || o.relay !== false);
  if (Number.isInteger(Number(o.fixed)) && Number(o.fixed) >= 0 && Number(o.fixed) <= 6) c.fixed = Number(o.fixed);
  if (typeof o.audio === 'boolean') c.audio = o.audio;
  if (typeof o.pc === 'boolean') c.pc = o.pc;
  if (SEGS.includes(o.seg)) c.seg = o.seg;
  if (!c.pc) c.seg = 'auto';
  // akey : clé d'accès créée dans le dashboard, nécessaire pour le réglage « addon » (vidéo relayée par ce serveur) ; sinon elle est oubliée
  if (c.seg === 'addon' && typeof o.akey === 'string') c.akey = o.akey.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 32);
  if (typeof o.tok === 'string' && /^[A-Za-z0-9_-]{20,600}$/.test(o.tok)) c.tok = o.tok;
  if (fmtLib.IDS.includes(o.fmt)) c.fmt = o.fmt;
  c.device = cleanDevice(o.device);
  return c;
}
const encode = o => Buffer.from(JSON.stringify(normalize(o))).toString('base64url');
function decode(s) { try { return normalize(JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8'))); } catch { return null; } }
function playback(cfg, feat) {
  const relay = cfg.relay && feat.relays;
  const cap = Math.min(cfg.cap || Infinity, feat.capMax || Infinity, AD_MODES[cfg.adMode].cap || Infinity);
  return {
    ...cfg,
    relay,
    liveAdMode: relay ? (cfg.vod ? 'swap' : cfg.adMode) : 'direct',
    cap: Number.isFinite(cap) ? cap : 0,
    hevc: cfg.hevc && feat.hevc && cfg.adMode !== 'shadow' && cfg.adMode !== 'proxy',
    pc: cfg.pc && feat.pc,
    audio: cfg.audio && feat.audio,
  };
}
const heightOf = name => Number((String(name).match(/(\d{3,4})p/) || [])[1]) || 0;
const fpsOf = name => Number((String(name).match(/\d{3,4}p(\d{2,3})/) || [])[1]) || 30;
function videoCodec(line) {
  const codecs = /CODECS="([^"]*)"/.exec(line)?.[1] || '';
  if (/\b(?:hev1|hvc1)\b/i.test(codecs)) return 'hevc';
  if (/\bav01\b/i.test(codecs)) return 'av1';
  if (/\bvp09\b/i.test(codecs)) return 'vp9';
  if (/\bavc[13]\b/i.test(codecs)) return 'avc';
  return '';
}

// retire d'une liste de lecture principale les qualités au-dessus du plafond choisi (si tout est retiré, on garde l'original)
function filterMaster(text, cfg, strict = false) {
  if (!cfg) return text;
  const lines = text.split(/\r?\n/), out = [], kept = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const res = lines[i].match(/RESOLUTION=(\d+)x(\d+)/), fr = lines[i].match(/FRAME-RATE=([\d.]+)/), codec = (lines[i].match(/CODECS="([^"]*)"/) || [])[1] || '';
      const w = res ? Number(res[1]) : 0, h = res ? Number(res[2]) : 0, f = fr ? Number(fr[1]) : 30, audioOnly = /audio_only/i.test(lines[i + 1] + lines[i]) || !res;
      const vertical = w > 0 && h > w; // qualités portrait (écran vertical) : retirées (Twitch Guard 1.15)
      const notH264 = !cfg.hevc && /(?:hev1|hvc1|av01|vp09)/i.test(codec) && !/avc1/i.test(codec); // sans l'option HEVC / AV1 : H.264 seulement
      const ok = audioOnly || (!vertical && !notH264 && (!cfg.cap || h <= cfg.cap) && (cfg.fps60 || f < 50));
      if (ok) { out.push(lines[i], lines[i + 1]); kept.push(h); }
      i++;
    } else out.push(lines[i]);
  }
  return strict || kept.some(h => h > 0) ? out.join('\n') : text;
}
const keepVariant = (v, cfg) => { const h = v.h || heightOf(v.name), f = v.fps || fpsOf(v.name); return (!cfg.cap || !h || h <= cfg.cap) && (cfg.fps60 || f < 50); };

module.exports = { PSEUDO_RE, DEFAULTS, CAPS, SEGS, AD_MODES, cleanPseudo, cleanDevice, normalize, encode, decode, playback, videoCodec, filterMaster, keepVariant, heightOf };
