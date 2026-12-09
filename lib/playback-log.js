'use strict';

const crypto = require('crypto');
const store = require('./store');

const recent = new Map();
const MARK = /#pb=([a-f0-9]{12})~([a-z0-9_]{3,25})~(\d+)~(\d+)~(avc|hevc|av1|vp9)?$/;
const newTrace = channel => ({ id: crypto.randomBytes(6).toString('hex'), channel });
const tag = (url, trace, variant = trace) => trace ? url + '#pb=' + [trace.id, trace.channel, variant.height || variant.h || 0, variant.fps || 0, variant.codec || ''].join('~') : url;
function untag(url) {
  const match = url && MARK.exec(url);
  if (!match) return { url, trace: null };
  const [, id, channel, height, fps, codec] = match;
  return { url: url.slice(0, match.index), trace: { id, channel, height: Number(height) || undefined, fps: Number(fps) || undefined, codec } };
}

function host(url) {
  try { return new URL(url).hostname.slice(0, 100); } catch { return undefined; }
}
function player(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (/mpv|ffmpeg|lavf/i.test(ua)) return 'mpv / FFmpeg';
  if (/stremio/i.test(ua)) return 'Stremio';
  if (/vlc/i.test(ua)) return 'VLC';
  if (/mozilla/i.test(ua)) return 'Navigateur';
  return undefined;
}
function failure(error) {
  const msg = String(error?.message || '');
  const status = Number(/HTTP\s+(\d{3})/i.exec(msg)?.[1]) || undefined;
  if (/timeout|timed out|dépassé/i.test(msg) || error?.name === 'TimeoutError') return { result: 'Délai dépassé', status };
  if (status) return { result: 'Refus ou erreur en amont', status };
  if (['conteneur incompatible', 'qualité compatible absente', 'pub détectée', 'flux indisponible'].includes(msg)) return { result: msg };
  const code = error?.cause?.code;
  return { result: /^[A-Z0-9_]{2,28}$/.test(code || '') ? 'Erreur réseau · ' + code : 'Échec en amont' };
}

function write(trace, fields) {
  if (trace) store.logPlayback({ ...trace, ...fields });
}
function sample(trace, kind, key, fingerprint, fields, now = Date.now()) {
  const previous = recent.get(key);
  const record = !previous || previous.fingerprint !== fingerprint || now - previous.logged >= 30000;
  if (record) write(trace, { stage: kind, ...fields });
  if (!previous && recent.size >= 420) recent.delete(recent.keys().next().value);
  recent.set(key, { ...previous, fingerprint, logged: record ? now : previous.logged });
}
function media(trace, { body, source, status, upstream, upstreamMs, ms, transport, reader, mode, ad, note, watchLive }) {
  if (!trace) return;
  const seqMatch = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(body);
  const seq = seqMatch ? Number(seqMatch[1]) : undefined;
  const segments = (body.match(/^#EXTINF:/gm) || []).length;
  const target = Number(/^#EXT-X-TARGETDURATION:(\d+)/m.exec(body)?.[1]) || undefined;
  const map = /^#EXT-X-MAP:/m.test(body);
  const format = /^[^#\s][^\r\n]*\.(?:m4s|mp4|cmfv|cmfa)(?:[?#\s]|$)/im.test(body) ? 'fMP4'
    : /^[^#\s][^\r\n]*\.ts(?:[?#\s]|$)/im.test(body) ? 'MPEG-TS' : undefined;
  const disc = (body.match(/^#EXT-X-DISCONTINUITY\r?$/gm) || []).length;
  const part = /^#EXT-X-PART:/m.test(body);
  const key = trace.id + '|media|' + (trace.height || 0) + '|' + (trace.codec || '');
  const now = Date.now(), previous = recent.get(key);
  const origin = crypto.createHash('sha256').update(source).digest('hex').slice(0, 12);
  const edge = seq === undefined ? undefined : seq + segments;
  const comparable = watchLive && edge !== undefined && previous?.origin === origin && previous.edge !== undefined && now - previous.seen < 60000;
  const unchangedSince = comparable && previous.edge === edge ? previous.unchangedSince : now;
  const stalled = comparable && previous.edge === edge && now - unchangedSince >= Math.max(12000, (target || 6) * 2000);
  const backwards = comparable && edge < previous.edge;
  const result = stalled ? 'Playlist figée' : backwards ? 'Séquence en recul' : segments === 0 && !part ? 'Aucun segment' : 'Playlist servie';
  const hostname = host(source);
  const level = stalled || backwards || (segments === 0 && !part) || note ? 'warn' : 'info';
  sample(trace, 'media', key, [result, hostname, format, map, transport, ad, note].join('|'), {
    result, level, host: hostname, status, upstream, upstreamMs, ms, transport, player: reader, mode, ad, note,
    seq, segments, target, disc, init: map, parts: part, format,
    stalledMs: stalled ? now - unchangedSince : undefined,
  }, now);
  Object.assign(recent.get(key), { origin, edge, unchangedSince, seen: now });
}

function segment(trace, { status, ms, ttfb, bytes, range, source, result }) {
  if (!trace) return;
  const level = status >= 400 || result ? 'warn' : 'info';
  sample(trace, 'segment', trace.id + '|segment|' + (trace.height || 0), [level, status, result].join('|'), {
    status, ms, ttfb, bytes, range, host: host(source), transport: 'addon', level, result: result || (status >= 400 ? 'Segment refusé en amont' : 'Segment transmis'),
  });
}

module.exports = { newTrace, tag, untag, host, player, failure, write, media, segment };
