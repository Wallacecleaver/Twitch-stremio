'use strict';

const AD_TAG = /(?:stitched-ad|twitch-stitched|X-TV-TWITCH-AD|(?:preroll|midroll)-)/i;
const AD_TITLE = /^#EXTINF:[\d.]+,\s*(?:Amazon|Adform|DCM|stitched[- ]ad)\b/i;
const AD_URL = /(?:\/(?:ads?|adsquared|_404|processing|stitched|adsegment)(?:\/|\?|$)|stitched-ad|[/.]amazon-adsystem\.com\/)/i;
const AD_ID = /\bID="(?:stitched-ad|ad|preroll|midroll)-/i;
// Titres de segments publicitaires (XtraPlus) : marque|identifiant, écran d'attente « slate », coupure commerciale.
const BRANDS = new Set('amazon adform dcm doubleclick freewheel innovid extremereach sizmek twitch google spotx magnite pubmatic xandr springserve flashtalking jivox celtra vast'.split(' '));
function adTitle(line) {
  const title = line.slice(line.indexOf(',') + 1).trim().toLowerCase();
  if (!line.includes(',') || !title || title === 'live') return false;
  const prefix = title.split('|')[0].trim();
  return BRANDS.has(prefix) || (title.includes('|') && !prefix.startsWith('live')) || /stitched|commercial|preroll|midroll|slate/.test(title);
}

function adRange(line) {
  if (!AD_TAG.test(line) && !AD_ID.test(line) && !/[:,]SCTE35-OUT=/i.test(line)) return null;
  const start = Date.parse(/\bSTART-DATE="([^"]+)"/.exec(line)?.[1]);
  const endDate = Date.parse(/\bEND-DATE="([^"]+)"/.exec(line)?.[1]);
  const duration = Number(/[:,]DURATION=([\d.]+)(?=,|$)/.exec(line)?.[1]);
  return { start, end: Number.isFinite(endDate) ? endDate : duration >= 0 ? start + duration * 1000 : Infinity };
}

// Compare the ad markers with the complete segments the player can actually read.
function adState(text) {
  if (!/stitched|twitch-ad|preroll|midroll|scte35|cue-out|adsquared|_404|processing|adsegment|amazon|adform|dcm|slate|commercial|\||\/ads?\/|ID="ad-|STREAM-SOURCE/i.test(text)) return 'clean';
  // dernière source annoncée par Twitch : autre que « live » = écran de coupure ou publicité
  const source = [...text.matchAll(/X-TV-TWITCH-STREAM-SOURCE="?([^",\r\n]*)/gi)].pop()?.[1];
  const notLive = source !== undefined && source.toLowerCase() !== 'live';
  const ranges = [];
  const segments = [];
  let time = NaN, duration = NaN, marked = false, upcoming = false, cue = false, undated = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-DATERANGE:')) {
      const range = adRange(line);
      if (range) ranges.push(range);
    } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      time = Date.parse(line.slice(line.indexOf(':') + 1));
    } else if (line === '#EXT-X-DISCONTINUITY') {
      time = NaN;
    } else if (line.startsWith('#EXTINF:')) {
      duration = Number(line.slice(8).split(',', 1)[0]) * 1000;
      marked ||= AD_TITLE.test(line) || adTitle(line) || (notLive && !/,\s*live\s*$/i.test(line));
    } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:') || line.startsWith('#EXT-X-PRELOAD-HINT:')) {
      upcoming ||= AD_TAG.test(line) || AD_URL.test(line);
    } else if (line.startsWith('#EXT-X-PART:')) {
      if (AD_TAG.test(line) || AD_URL.test(line)) return 'active';
    } else if (/^#EXT-X-CUE-(?:OUT(?:-CONT)?|IN)(?::|$)/i.test(line)) {
      cue = !line.startsWith('#EXT-X-CUE-IN');
    } else if (/^#EXT-X-SCTE35(?:-(?:OUT|CONT))?(?::|$)/i.test(line) || (line.startsWith('#') && AD_TAG.test(line))) {
      marked = true;
    } else if (!line.startsWith('#') && Number.isFinite(duration)) {
      if (marked || cue || AD_TAG.test(line) || AD_URL.test(line)) return 'active';
      if (Number.isFinite(time)) segments.push([time, time + duration]);
      else undated = true;
      time += duration;
      duration = NaN;
      marked = false;
    }
  }

  const edge = segments.at(-1)?.[1];
  for (const { start, end } of ranges) {
    if (!Number.isFinite(start) || !Number.isFinite(edge) || start >= edge) upcoming = true;
    else if (segments.some(([from, to]) => from < end && to > start)) return 'active';
    else if (undated) upcoming = true;
  }
  return upcoming || cue || marked ? 'upcoming' : 'clean';
}

module.exports = adState;
