'use strict';

const { randomBytes } = require('node:crypto');
const { pathOf, readLivePlaylist, writeLivePlaylist } = require('./live-playlist');

const IDLE_MS = 45000;
const HISTORY_SECONDS = 300;
const SEGMENT_BYTES = 2 * 1024 * 1024;
const SESSION_BYTES = 28 * 1024 * 1024;
const TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_SESSIONS = 6;
const MAX_PER_PROFILE = 3;

const failure = (status, message) => Object.assign(new Error(message), { status });

function upstreamMediaUrl(value) {
  const url = new URL(value);
  return url.protocol === 'https:' && /(?:^|\.)(?:ttvnw\.net|cloudfront\.net)$/.test(url.hostname);
}

async function mediaBytes(url, fetchMedia) {
  if (!upstreamMediaUrl(url)) throw failure(502, 'Source vidéo non compatible avec cet aperçu.');
  const response = await fetchMedia(url, { redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok || !response.body) throw failure(502, 'Segment vidéo indisponible.');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > SEGMENT_BYTES) throw failure(502, 'Segment trop volumineux pour cet aperçu.');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  if (!length) throw failure(502, 'Segment vidéo vide.');
  return Buffer.concat(chunks, length);
}

module.exports = function createDvr(fetchMedia, now = Date.now) {
  const sessions = new Map();
  let total = 0;

  function forgetOldest(state) {
    const segment = state.segments.shift();
    if (!segment) return;
    state.files.delete(segment.file);
    state.seconds -= segment.duration;
    if (segment.discontinuity) state.discontinuitySequence++;
    state.bytes -= segment.size;
    total -= segment.size;
    if (segment.map && !state.segments.some(segmentInWindow => segmentInWindow.map === segment.map)) {
      const init = state.maps.get(segment.map);
      state.maps.delete(segment.map);
      state.files.delete(init.file);
      state.bytes -= init.data.length;
      total -= init.data.length;
    }
  }

  function evictIdle() {
    for (const [key, state] of sessions) {
      if (!state.refresh && now() - state.seen > IDLE_MS) {
        total -= state.bytes;
        sessions.delete(key);
      }
    }
  }

  function getState(profile, channel, resolveSource) {
    const key = profile + '/' + channel;
    evictIdle();
    let state = sessions.get(key);
    if (!state) {
      const scoped = [...sessions.values()].filter(session => session.profile === profile);
      if (scoped.length >= MAX_PER_PROFILE || sessions.size >= MAX_SESSIONS) throw failure(429, 'Les aperçus sont occupés. Réessaie dans un instant.');
      state = { profile, token: randomBytes(12).toString('base64url'), seen: now(), resolveSource,
        segments: [], files: new Map(), maps: new Map(), bytes: 0, seconds: 0,
        discontinuitySequence: 0, next: 0, nextMap: 0, target: 0, version: 3, refreshedAt: -Infinity };
      sessions.set(key, state);
    }
    state.seen = now();
    return state;
  }

  function makeRoom(state, size) {
    while (state.segments.length > 3 && (state.bytes + size > SESSION_BYTES || total + size > TOTAL_BYTES)) forgetOldest(state);
    if (state.bytes + size > SESSION_BYTES || total + size > TOTAL_BYTES) throw failure(429, 'Le tampon vidéo est plein. Réessaie dans un instant.');
  }

  function append(state, segment, data, init, gap) {
    makeRoom(state, data.length + (init?.length || 0));
    if (segment.map && !state.maps.has(segment.map)) {
      const file = 'init-' + state.nextMap++ + '.mp4';
      state.maps.set(segment.map, { file, data: init });
      state.files.set(file, { data: init, type: 'video/mp4' });
      state.bytes += init.length;
      total += init.length;
    }
    const sequence = state.next++, file = sequence + (segment.map ? '.m4s' : '.ts');
    const discontinuity = segment.discontinuity || gap;
    state.files.set(file, { data, type: segment.map ? 'video/mp4' : 'video/mp2t' });
    state.segments.push({ ...segment, sequence, file, size: data.length, discontinuity });
    state.seconds += segment.duration;
    state.bytes += data.length;
    total += data.length;
    while (state.segments.length > 3 && (state.seconds > HISTORY_SECONDS || state.segments.length > 180)) forgetOldest(state);
  }

  async function refresh(state) {
    state.load ||= await state.resolveSource();
    let source;
    try { source = await state.load(); }
    catch (error) {
      state.load = null;
      throw error;
    }
    const playlist = source.ok && readLivePlaylist(source.text, source.url);
    if (!playlist) throw failure(502, 'Le direct ne fournit pas de playlist compatible avec le rembobinage.');
    if (!state.target) state.target = playlist.target;
    if (playlist.segments.some(segment => Math.round(segment.duration) > state.target)) {
      // TARGETDURATION is immutable for a live playlist. Reopen using the new stream.
      throw failure(502, 'Le format du direct a changé. Rouvre l’aperçu.');
    }
    state.version = Math.max(state.version, playlist.version, 6);
    const last = state.segments.at(-1);
    const overlap = last ? playlist.segments.findIndex(segment => pathOf(segment.url) === pathOf(last.url)) : -1;
    const edge = last ? last.date + last.duration * 1000 : NaN;
    const available = overlap >= 0 ? playlist.segments.slice(overlap + 1)
      : playlist.segments.filter(segment => !Number.isFinite(edge) || !Number.isFinite(segment.date) || segment.date >= edge - 250);
    const candidates = available.filter(segment => !state.segments.some(saved => pathOf(saved.url) === pathOf(segment.url))).slice(-5);
    let gap = !!last && (overlap < 0 || available.length > 5);
    const maps = new Map();
    const downloaded = await Promise.allSettled(candidates.map(async segment => {
      const data = await mediaBytes(segment.url, fetchMedia);
      let init = null;
      if (segment.map) {
        if (!maps.has(segment.map)) maps.set(segment.map, state.maps.get(segment.map)?.data || mediaBytes(segment.map, fetchMedia));
        init = await maps.get(segment.map);
      }
      return { segment, data, init };
    }));
    for (const item of downloaded) {
      if (item.status === 'rejected') { gap = true; continue; }
      const { segment, data, init } = item.value;
      append(state, segment, data, init, gap);
      gap = false;
    }
    if (!state.segments.length && downloaded[0]?.status === 'rejected') throw downloaded[0].reason;
    state.refreshedAt = now();
  }

  async function playlist(profile, channel, resolveSource, prefix) {
    const state = getState(profile, channel, resolveSource);
    if (state.refresh) await state.refresh;
    else if (now() - state.refreshedAt >= 800) {
      state.refresh = refresh(state).finally(() => { state.refresh = null; });
      try { await state.refresh; }
      catch (error) {
        if (!state.segments.length || error.status === 429 || now() - state.refreshedAt > 12000) {
          if (!state.segments.length) sessions.delete(profile + '/' + channel);
          throw error;
        }
      }
    }
    if (!state.segments.length) throw failure(503, 'Le direct prépare ses premiers segments. Réessaie dans un instant.');
    const url = file => prefix + '/' + state.token + '/' + file;
    const segments = state.segments.map(segment => ({ ...segment, url: url(segment.file),
      map: segment.map ? url(state.maps.get(segment.map).file) : null }));
    const margin = 3 * state.target;
    return writeLivePlaylist({ ...state, segments }, state.seconds > margin ? margin : 0);
  }

  function segment(profile, token, file) {
    evictIdle();
    const state = [...sessions.values()].find(session => session.profile === profile && session.token === token);
    const entry = state?.files.get(file);
    if (entry) state.seen = now();
    return entry;
  }

  const cleanup = setInterval(evictIdle, IDLE_MS);
  cleanup.unref();
  return { playlist, segment, close: () => clearInterval(cleanup) };
};
