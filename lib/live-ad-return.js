'use strict';

const KEEP_MS = 20000;
const CLEAN_STREAK = 3; // comme XtraPlus : 3 listes principales propres d'affilée avant de revenir
const CATCH_UP_MS = 8000;
const REFRESH_MS = 750;
const MAX_PLAYLISTS = 200;

// Calcule la fin du dernier segment complet sur l'horloge du programme HLS.
// Les numéros de séquence peuvent différer entre le flux principal et le secours.
function playlistEnd(text) {
  let end = NaN, start = NaN, duration = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) start = Date.parse(line.slice(line.indexOf(':') + 1));
    else if (line.startsWith('#EXTINF:')) duration = Number(line.slice('#EXTINF:'.length).split(',', 1)[0]);
    else if (line === '#EXT-X-DISCONTINUITY') end = NaN;
    else if (line && !line.startsWith('#') && duration !== null) {
      end = (Number.isFinite(start) ? start : end) + duration * 1000;
      start = NaN;
      duration = null;
    }
  }
  return end;
}

module.exports = function createLiveAdReturn(fetchPlaylist, isCleanMedia) {
  const active = new Map();

  function remember(primary, { url, r, variant }) {
    const end = playlistEnd(r.text);
    active.delete(primary);
    if (!Number.isFinite(end)) return;
    if (active.size >= MAX_PLAYLISTS) active.delete(active.keys().next().value);
    active.set(primary, { url, end, variant, seen: Date.now(), until: 0, clean: 0 });
  }

  async function resume(primary, r) {
    const previous = active.get(primary);
    if (!previous) return r;
    const now = Date.now(), end = playlistEnd(r.text);
    const holding = ++previous.clean < CLEAN_STREAK;
    if (!Number.isFinite(end) || (!holding && end >= previous.end) || now - previous.seen >= KEEP_MS || (previous.until && now >= previous.until)) {
      active.delete(primary);
      return r;
    }

    // Twitch Guard 1.16.3 attend que le flux principal rattrape le secours.
    // On garde le secours à jour pendant l'attente, avec une limite si le retard persiste.
    if (!holding) previous.until ||= now + CATCH_UP_MS;
    const limit = previous.until || now + CATCH_UP_MS;
    let timer;
    const alternate = await Promise.race([
      fetchPlaylist(previous.url).catch(() => null),
      new Promise(resolve => { timer = setTimeout(resolve, Math.min(REFRESH_MS, limit - now), null); }),
    ]).finally(() => clearTimeout(timer));
    if (active.get(primary) !== previous) return r;
    const alternateEnd = alternate && isCleanMedia(alternate) ? playlistEnd(alternate.text) : NaN;
    if (Date.now() >= limit || !Number.isFinite(alternateEnd) || alternateEnd < previous.end) {
      active.delete(primary);
      return r;
    }
    previous.end = alternateEnd;
    previous.seen = Date.now();
    return { ...alternate, variant: previous.variant };
  }

  return { remember, resume };
};
