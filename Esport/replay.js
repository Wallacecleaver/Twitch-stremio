'use strict';

const { filterMaster } = require('../lib/settings');

// Garde dans une liste de lecture de rediffusion les segments entre `start` et `end` (secondes) ; segments « -unmuted » → « -muted » (CDN).
function trim(media, start = 0, end = null) {
  const from = Math.max(0, start - 3), to = end != null ? end + 6 : Infinity;
  const body = [];
  let t = 0, pending = [], map = '', lastMap = '';
  for (const raw of media.split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#EXT-X-ENDLIST') || line.startsWith('#EXT-X-MEDIA-SEQUENCE') || line.startsWith('#EXT-X-PLAYLIST-TYPE')) continue;
    if (line.startsWith('#EXT-X-MAP:')) { map = line; continue; }
    if (line.startsWith('#')) {
      if (/^#(?:EXTINF:|EXT-X-(?:DISCONTINUITY$|GAP$|BYTERANGE:))/.test(line)) pending.push(line);
      continue;
    }
    const inf = pending.find(l => l.startsWith('#EXTINF')), dur = inf ? parseFloat(inf.slice(8)) || 0 : 0, s0 = t; t += dur;
    if (dur && t > from && s0 < to) {
      if (map !== lastMap) { body.push(map); lastMap = map; }
      body.push(...pending, line.replace(/-unmuted(?=\.)/g, '-muted'));
    }
    pending = [];
  }
  if (!body.length) throw new Error('aucun segment dans la fenêtre demandée');
  const tv = Math.max(...body.filter(l => l.startsWith('#EXTINF')).map(l => Math.ceil(parseFloat(l.slice(8)) || 0)), 2);
  return { body, target: tv };
}

async function mediaOf(id, { cfg, auth, vodMaster, absolutize, variantsOf, byQuality, fetchPlaylist }) {
  const master = await vodMaster(id, auth, null, cfg.hevc);
  const filtered = filterMaster(absolutize(master.text, master.url), cfg, true);
  const best = variantsOf(filtered).filter(v => !v.audio).sort(byQuality)[0];
  if (!best) throw new Error('Qualité de rediffusion indisponible');
  const media = await fetchPlaylist(best.url);
  if (!media.ok || !media.text.startsWith('#EXTM3U')) throw new Error('Rediffusion indisponible');
  return absolutize(media.text, media.url);
}

async function playlist(parts, twitchVideo) {
  const videos = new Map(), chunks = [];
  for (const part of parts) {
    if (!/^\d{1,20}$/.test(part.v)) throw new Error('Rediffusion invalide.');
    if (!videos.has(part.v)) videos.set(part.v, await mediaOf(part.v, twitchVideo));
    chunks.push(trim(videos.get(part.v), part.s, part.e));
  }
  return [
    '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:' + Math.max(...chunks.map(c => c.target)),
    '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD',
    ...chunks.flatMap((c, i) => i ? ['#EXT-X-DISCONTINUITY', ...c.body] : c.body),
    '#EXT-X-ENDLIST', '',
  ].join('\n');
}

module.exports = { playlist };
