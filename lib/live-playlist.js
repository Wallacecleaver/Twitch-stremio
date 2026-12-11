'use strict';

function httpsUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function readLivePlaylist(text, base) {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  if (lines[0] !== '#EXTM3U' || lines.some(line => /^#EXT-X-(?:ENDLIST|PLAYLIST-TYPE|SKIP|GAP|BYTERANGE)(?::|$)/.test(line))) return null;
  let target = 0, sequence = 0, discontinuitySequence = 0, version = 3;
  let duration = null, date = NaN, discontinuity = false, map = null;
  const segments = [];
  for (const line of lines) {
    if (line.startsWith('#EXT-X-TARGETDURATION:')) target = Number(line.slice(22));
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.slice(22));
    else if (line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) discontinuitySequence = Number(line.slice(30));
    else if (line.startsWith('#EXT-X-VERSION:')) version = Number(line.slice(15));
    else if (line.startsWith('#EXT-X-KEY:') && !/^#EXT-X-KEY:METHOD=NONE(?:,|$)/.test(line)) return null;
    else if (line.startsWith('#EXT-X-MAP:')) {
      if (/,BYTERANGE=/.test(line)) return null;
      map = httpsUrl(/\bURI="([^"]+)"/.exec(line)?.[1], base);
      if (!map) return null;
    } else if (line === '#EXT-X-DISCONTINUITY') {
      discontinuity = true;
      date = NaN;
    } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) date = Date.parse(line.slice(25));
    else if (line.startsWith('#EXTINF:')) duration = Number(line.slice(8).split(',', 1)[0]);
    else if (line && !line.startsWith('#')) {
      const url = httpsUrl(line, base);
      if (!url || !Number.isFinite(duration) || duration <= 0 || duration > 60) return null;
      segments.push({ url, duration, date, discontinuity, map, sequence: sequence + segments.length });
      date += duration * 1000;
      discontinuity = false;
      duration = null;
    }
  }
  if (![target, sequence, discontinuitySequence, version].every(Number.isSafeInteger) || target <= 0 || sequence < 0 || discontinuitySequence < 0 || !segments.length) return null;
  return { target, sequence, discontinuitySequence, version, segments };
}

function writeLivePlaylist({ segments, target, version, discontinuitySequence }, startOffset = 0) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:' + version, '#EXT-X-TARGETDURATION:' + target,
    '#EXT-X-MEDIA-SEQUENCE:' + segments[0].sequence, '#EXT-X-DISCONTINUITY-SEQUENCE:' + discontinuitySequence];
  if (startOffset > 0) lines.push('#EXT-X-START:TIME-OFFSET=-' + startOffset);
  let map = null;
  for (const segment of segments) {
    if (segment.discontinuity) lines.push('#EXT-X-DISCONTINUITY');
    if (segment.map && segment.map !== map) lines.push('#EXT-X-MAP:URI="' + segment.map + '"');
    if (Number.isFinite(segment.date)) lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(segment.date).toISOString());
    lines.push('#EXTINF:' + segment.duration + ',', segment.url);
    map = segment.map;
  }
  return lines.join('\n') + '\n';
}

const pathOf = url => new URL(url).pathname;

module.exports = { readLivePlaylist, writeLivePlaylist, pathOf };
