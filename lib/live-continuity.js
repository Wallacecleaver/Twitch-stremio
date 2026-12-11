'use strict';

const { pathOf, readLivePlaylist, writeLivePlaylist } = require('./live-playlist');

const MAX_PLAYLISTS = 120;
const MAX_SEGMENTS = 24;
const MAX_IDLE = 30000;
const CLOCK_MARGIN = 350;

function sameSegment(a, b) {
  return Math.abs(a.duration - b.duration) < .05 && pathOf(a.url) === pathOf(b.url);
}

function followingSegments(previous, incoming, sameSource) {
  const last = previous.segments.at(-1);
  const overlap = incoming.segments.findIndex(segment => sameSegment(last, segment));
  if (overlap !== -1) return { segments: incoming.segments.slice(overlap + 1), seamless: true };
  if (sameSource) {
    const match = incoming.segments.findIndex(segment => segment.sequence === previous.upstreamEnd);
    if (match !== -1 && (!Number.isFinite(last.date) || Math.abs(incoming.segments[match].date - last.date) <= CLOCK_MARGIN)) {
      return { segments: incoming.segments.slice(match + 1), seamless: true };
    }
  }
  const edge = last.date + last.duration * 1000;
  const boundary = incoming.segments.findIndex(segment => Math.abs(segment.date - edge) <= CLOCK_MARGIN);
  if (boundary !== -1) return { segments: incoming.segments.slice(boundary), seamless: false };
  return null;
}

// Number the output from the first playlist seen by the player. A backup can
// have a different media sequence, even if it carries the same live content.
module.exports = function createContinuity() {
  const windows = new Map();
  return function splice(key, result, { primary, compatible, clean }, now = Date.now()) {
    const playlist = compatible && clean ? readLivePlaylist(result.text, result.url) : null;
    if (!playlist || playlist.segments.some(segment => segment.map) || playlist.segments.length > MAX_SEGMENTS) {
      windows.delete(key);
      return null;
    }
    const previous = windows.get(key);
    const source = primary ? 'primary' : pathOf(result.url);
    const upstreamEnd = playlist.segments.at(-1).sequence;
    const original = () => {
      windows.delete(key);
      if (windows.size >= MAX_PLAYLISTS) windows.delete(windows.keys().next().value);
      windows.set(key, { ...playlist, source, upstreamEnd, active: !primary, seen: now });
      return null;
    };
    if (!previous || now - previous.seen > MAX_IDLE || previous.target !== playlist.target) return original();
    if (!previous.active && primary) return original();
    const sameSource = previous.source === source;
    const next = followingSegments(previous, playlist, sameSource);
    if (!next) return original();
    if (!next.segments.length) return now - previous.seen <= previous.target * 2000 ? writeLivePlaylist(previous) : original();

    const lastSequence = previous.segments.at(-1).sequence;
    const additions = next.segments.map((segment, i) => ({ ...segment, sequence: lastSequence + i + 1,
      discontinuity: segment.discontinuity || (!next.seamless && i === 0) }));
    const segments = previous.segments.concat(additions);
    let remaining = segments.reduce((total, segment) => total + segment.duration, 0);
    let discontinuitySequence = previous.discontinuitySequence;
    while (segments.length > playlist.segments.length && remaining - segments[0].duration >= previous.target * 3) {
      const removed = segments.shift();
      remaining -= removed.duration;
      if (removed.discontinuity) discontinuitySequence++;
    }
    if (segments.length > MAX_SEGMENTS) return original();
    const state = { ...playlist, version: Math.max(previous.version, playlist.version), segments, discontinuitySequence, source, upstreamEnd, active: true, seen: now };
    windows.set(key, state);
    return writeLivePlaylist(state);
  };
};
