'use strict';

const LISTS = {
  suivies: { label: 'Mes chaînes suivies', hint: 'Compte Twitch lié', limit: 300 },
  fr: { label: 'Lives en français', hint: 'Chaînes francophones en direct', limit: 60 },
  top: { label: 'Top Twitch', hint: 'Lives les plus regardés', limit: 60 },
};
const DEFAULT_LISTS = ['suivies', 'fr'];
const FAST_USER_AGENT = 'TwitchIO-Jellyfin';

function parseLists(params) {
  const raw = params.get('listes');
  if (raw === null) return DEFAULT_LISTS;
  return [...new Set(raw.toLowerCase().split(',').map(s => s.trim()))]
    .filter(key => Object.hasOwn(LISTS, key));
}

function guideUrl(prefix, lists) {
  return prefix + '/Jellyfin/guide.xml?listes=' + lists.join(',');
}

const channelId = login => 'twitch.' + login;
const m3uText = s => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
const attr = s => m3uText(s).replace(/"/g, '’');
const xml = s => String(s ?? '').replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const xmltvTime = t => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';

function playlist(channels, prefix, lists) {
  const epg = attr(guideUrl(prefix, lists));
  const lines = ['#EXTM3U x-tvg-url="' + epg + '" url-tvg="' + epg + '"'];
  channels.forEach((c, i) => {
    const name = m3uText(c.name) || c.login;
    const logo = c.avatar ? ' tvg-logo="' + attr(c.avatar) + '"' : '';
    lines.push('#EXTINF:-1 tvg-id="' + channelId(c.login) + '" tvg-name="' + attr(name) + '"' + logo +
      ' tvg-chno="' + (i + 1) + '" group-title="' + attr(c.group) + '",' + name);
    lines.push(prefix + '/p/' + c.login + '.m3u8');
  });
  return lines.join('\n') + '\n';
}

const guideCache = new Map();
const GUIDE_TTL = 5 * 60e3;

async function guideData(channels, query) {
  const now = Date.now(), result = new Map(), missing = [];
  for (const { login } of channels) {
    const entry = guideCache.get(login);
    if (entry?.exp > now) result.set(login, entry.data);
    else missing.push(login);
  }

  // Répartit les lectures en lots et garde une échéance globale pour le rafraîchissement du guide.
  const signal = AbortSignal.timeout(10000);
  const batchSize = 12;
  const load = async batch => {
    const fetchBatch = withSchedule => {
      const schedule = withSchedule ? ' channel { schedule { segments { title startAt endAt } } }' : '';
      const fields = batch.map((login, i) => 'u' + i + ': user(login: ' + JSON.stringify(login) +
        ') { stream { createdAt title game { displayName } }' + schedule + ' }');
      return query('query { ' + fields.join(' ') + ' }', signal).catch(() => null);
    };
    let data = await fetchBatch(true);
    if (!signal.aborted && !Object.keys(data || {}).length) data = await fetchBatch(false);
    batch.forEach((login, i) => {
      const user = data?.['u' + i];
      if (!user || !Object.hasOwn(user, 'stream')) return;
      const entry = { live: user.stream, schedule: user.channel?.schedule?.segments || [] };
      result.set(login, entry);
      guideCache.set(login, { data: entry, exp: Date.now() + GUIDE_TTL });
    });
  };
  for (let i = 0; i < missing.length && !signal.aborted; i += 3 * batchSize) {
    const batches = [i, i + batchSize, i + 2 * batchSize]
      .filter(offset => offset < missing.length).map(offset => load(missing.slice(offset, offset + batchSize)));
    await Promise.all(batches);
  }
  while (guideCache.size > 1500) guideCache.delete(guideCache.keys().next().value);
  return result;
}

const HOUR = 3600000;
function programmes(channel, data, now) {
  const from = now - 6 * HOUR, to = now + 72 * HOUR;
  const live = data ? data.live : channel.live;
  const upcoming = (data?.schedule || []).map(s => ({
    start: Date.parse(s?.startAt), stop: Date.parse(s?.endAt), title: s?.title || channel.name,
    desc: 'Live prévu sur Twitch.',
  })).filter(p => p.start < to && p.stop > now && p.start < p.stop).sort((a, b) => a.start - b.start);

  const timeline = [];
  if (live) {
    const start = Math.min(now, Date.parse(live.createdAt) || now - HOUR);
    const current = upcoming.find(p => p.start <= now);
    const next = upcoming.find(p => p.start > now);
    // Twitch ne fournit pas l’heure de fin d’un live en cours.
    const stop = Math.min(current?.stop ?? now + 4 * HOUR, next?.start ?? to);
    timeline.push({ start, stop, title: live.title || channel.name + ' en direct', game: live.game?.displayName, desc: 'En direct sur Twitch.' });
  }

  const entries = [];
  let cursor = from;
  const fill = stop => {
    const title = data && !live ? 'Hors ligne' : 'Programme indisponible';
    while (cursor < stop) {
      const end = Math.min(stop, cursor + 6 * HOUR);
      entries.push({ start: cursor, stop: end, title });
      cursor = end;
    }
  };
  for (const p of [...timeline, ...upcoming]) {
    const start = Math.max(cursor, p.start), stop = Math.min(to, p.stop);
    if (start >= stop) continue;
    fill(start);
    entries.push({ ...p, start, stop });
    cursor = stop;
  }
  fill(to);
  return entries;
}

function guide(channels, data, { name, now = Date.now() }) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="' + xml(name) + '">'];
  for (const c of channels) {
    const icon = c.avatar ? '<icon src="' + xml(c.avatar) + '"/>' : '';
    lines.push('<channel id="' + channelId(c.login) + '"><display-name>' + xml(c.name) + '</display-name>' + icon +
      '<url>https://www.twitch.tv/' + c.login + '</url></channel>');
  }
  for (const c of channels) {
    for (const p of programmes(c, data.get(c.login), now)) {
      lines.push('<programme start="' + xmltvTime(p.start) + '" stop="' + xmltvTime(p.stop) + '" channel="' + channelId(c.login) + '">' +
        '<title>' + xml(p.title) + '</title>' + (p.desc ? '<desc lang="fr">' + xml(p.desc) + '</desc>' : '') +
        (p.game ? '<category>' + xml(p.game) + '</category>' : '') + '</programme>');
    }
  }
  lines.push('</tv>');
  return lines.join('\n') + '\n';
}

module.exports = { LISTS, DEFAULT_LISTS, FAST_USER_AGENT, parseLists, playlist, guide, guideData };
