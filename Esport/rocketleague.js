'use strict';

const { norm, slug, yearOf } = require('./model');

// BLAST a déplacé Rocket League de rocketleague.blast.tv vers blast.tv/rl : on lit la nouvelle adresse, l'ancienne sert de repli.
const SITES = ['https://blast.tv/rl', 'https://rocketleague.blast.tv'];
const SITE = SITES[0];
const API = 'https://api.blast.tv/v2/games/rl/tournaments/';
const ASSETS = 'https://assets.blast.tv/images/tournament/';
const OFFICIAL = 'https://www.rocketleague.com/competitive/schedule';
const HOSTS = /^(?:blast\.tv|rocketleague\.blast\.tv|api\.blast\.tv|www\.rocketleague\.com|rocketleague\.com)$/;
const EVENT_ID = /^[a-z0-9-]{1,110}$/;
const MATCH_ID = /^[a-z0-9-]{8,70}$/i;
const DAY = 24 * 3600e3;
// Nombre d'éditions terminées gardées par catégorie ; les tournois en cours ou à venir sont toujours gardés.
const HISTORY = { rlopen: 10, rlmajor: 4, rlworld: 2, rlclub: 12, rlewc: 4 };
const TEAM_CODES = {
  karminecorp: 'KC', gentlemates: 'M8', vitality: 'VIT', teamvitality: 'VIT', ninjasinpyjamas: 'NIP', gengmobil1racing: 'GEN.G',
  teamfalcons: 'FAL', spacestation: 'SSG', spacestationgaming: 'SSG', shopifyrebellion: 'SR', manchestercity: 'MCI',
  allgamersglobal: 'AG', teamheretics: 'TH', geekayesports: 'GK', twistedminds: 'TM', fazeesports: 'FAZE', fazeclan: 'FAZE',
  wolvesesports: 'WLV', furia: 'FUR', futesports: 'FUT', teamvision: 'VSN', pcsstride: 'PCS', nrg: 'NRG', m80: 'M80',
  pioneers: 'PNR', wildcard: 'WC', pwr: 'PWR',
};
const ALIASES = { vitality: ['Team Vitality'], fazeesports: ['FaZe Clan', 'FaZe'], gengmobil1racing: ['Gen.G'], allgamersglobal: ['All Gamers', 'AG.AL'], manchestercity: ['Man City'] };
const memo = new Map();
let tournamentList, officialList;

function competition(name) {
  if (/esports world cup|\bewc\b/i.test(name)) return 'rlewc';
  if (/\bclub\b|kick-?off/i.test(name)) return 'rlclub';
  if (/world championship|\bworlds\b/i.test(name)) return 'rlworld';
  if (/\bmajor\b/i.test(name)) return 'rlmajor';
  if (/\b(?:rlcs|regional|open|lcq|tiebreaker)\b/i.test(name)) return 'rlopen';
  return '';
}

// Suit les redirections uniquement vers BLAST ou rocketleague.com.
async function request(url, signal, accept) {
  const res = await fetch(url, { signal, redirect: 'follow', headers: { Accept: accept, 'User-Agent': 'Mozilla/5.0 (TwitchIO; addon Stremio personnel)' } });
  const final = new URL(res.url || url);
  if (final.protocol !== 'https:' || !HOSTS.test(final.hostname)) throw new Error('Redirection refusée vers ' + final.hostname);
  if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
  return res;
}

const decode = s => String(s || '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;|&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const textOf = html => decode(String(html || '').replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, '\n')).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const tournamentPath = value => {
  try {
    const u = new URL(value, SITE + '/');
    const m = /^(?:\/rl)?\/tournaments\/([a-z0-9-]{1,110})\/?$/.exec(u.pathname);
    return /(?:^|\.)blast\.tv$/.test(u.hostname) && m ? m[1] : '';
  } catch { return ''; }
};
const editionOf = (name, id) => Number(/\b(20\d\d)\b/.exec(name)?.[1] || /-(20\d\d)$/.exec(id || '')?.[1]) || 0;
const logoOf = id => ASSETS + id + '?width=512&format=webp';

function addEvent(events, id, name, extra = {}) {
  name = String(name || '').replace(/\s+/g, ' ').trim().replace(/^(.{6,}?) \1(?: .*)?$/, '$1');
  const comp = competition(name) || competition(id.replace(/-/g, ' '));
  if (!comp || !EVENT_ID.test(id) || events.has(id)) return;
  events.set(id, { id, name, comp, edition: editionOf(name, id), logo: logoOf(id), ...extra });
}

// Liste des tournois : données structurées (JSON-LD), sinon liens de la page.
function parseList(html) {
  const events = new Map();
  for (const [, json] of String(html).matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(json); } catch { continue; }
    for (const list of [data, ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])]) {
      if (list?.['@type'] !== 'ItemList' || !Array.isArray(list.itemListElement)) continue;
      for (const entry of list.itemListElement) {
        const item = entry?.item || entry;
        if (item?.['@type'] !== 'SportsEvent' || typeof item.name !== 'string' || typeof item.url !== 'string') continue;
        const start = Date.parse(item.startDate || ''), end = Date.parse(item.endDate || '');
        addEvent(events, tournamentPath(item.url), item.name, { start: Number.isFinite(start) ? start : null, end: Number.isFinite(end) ? end : null });
      }
    }
  }
  for (const [, href, inner] of String(html).matchAll(/<a\b[^>]*\bhref=["']([^"']*\/tournaments\/[a-z0-9-]+\/?)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const id = tournamentPath(decode(href)), lines = textOf(inner);
    if (id && lines.length) addEvent(events, id, lines[0]);
  }
  return [...events.values()];
}

async function list(signal, force) {
  if (!force && tournamentList?.expires > Date.now()) return tournamentList.events;
  let lastError;
  for (const site of SITES) {
    try {
      const res = await request(site + '/tournaments', signal, 'text/html');
      const events = parseList(await res.text());
      if (!events.length) throw new Error('aucun tournoi lu');
      tournamentList = { events, expires: Date.now() + 10 * 60e3 };
      return events;
    } catch (e) { lastError = e; }
  }
  if (tournamentList?.events.length) return tournamentList.events;
  throw new Error('BLAST · liste de tournois indisponible (' + (lastError?.message || 'erreur') + ')');
}

// ---------- calendrier officiel rocketleague.com/competitive/schedule ----------
const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const DATES = /^([A-Z]{3})\.? (\d{1,2})(?: ?[-–] ?(?:([A-Z]{3})\.? )?(\d{1,2}))?,? (20\d\d)$/i;
function dates(line) {
  const m = DATES.exec(line);
  if (!m || !(m[1].toUpperCase() in MONTHS)) return null;
  const year = Number(m[5]), m1 = MONTHS[m[1].toUpperCase()], m2 = m[3] ? MONTHS[m[3].toUpperCase()] : m1;
  if (m2 === undefined) return null;
  const startYear = m2 < m1 ? year - 1 : year;
  return { start: Date.UTC(startYear, m1, Number(m[2]), 12), end: Date.UTC(year, m2, Number(m[4] || m[2]), 22) };
}
function parseOfficial(html) {
  const lines = textOf(html), out = [], seen = new Set();
  const links = [...String(html).matchAll(/href=["']([^"']*blast\.tv[^"']*\/tournaments\/[a-z0-9-]+\/?)["']/gi)].map(m => tournamentPath(decode(m[1]))).filter(Boolean);
  let section = '';
  for (let i = 0; i < lines.length; i++) {
    if (/^upcoming events$/i.test(lines[i])) section = 'upcoming';
    else if (/^(?:completed|past) events$/i.test(lines[i])) section = 'done';
    else if (/^(?:live|ongoing) events$/i.test(lines[i])) section = 'live';
    const when = dates(lines[i]);
    if (!when) continue;
    let j = i - 1;
    while (j >= 0 && /\bteams?\b.*•/i.test(lines[j])) j--;
    const meta = lines[j + 1] && /\bteams?\b.*•/i.test(lines[j + 1]) ? lines[j + 1].split('•').map(s => s.trim()) : [];
    let region = '';
    if (j >= 0 && /^[A-Z]{2,4}$/.test(lines[j])) region = lines[j--];
    const name = lines[j];
    if (!name || name.length > 90 || !competition(name) || dates(name)) continue;
    const key = norm(name) + ':' + when.start;
    if (seen.has(key)) continue;
    seen.add(key);
    const base = slug(name), blast = links.find(id => id === base) || links.find(id => id.startsWith(base.replace(/-20\d\d$/, '')) && editionOf('', id) === editionOf(name));
    out.push({
      name, region, comp: competition(name), start: when.start, end: when.end, section,
      teams: Number(/(\d+)\s+teams?/i.exec(meta[0] || '')?.[1]) || null,
      prize: meta.find(s => /^[$€£][\d,.]+/.test(s)) || '', location: meta.length > 1 ? meta[meta.length - 1] : '',
      id: blast || base,
    });
  }
  return out;
}
async function official(signal, force) {
  if (!force && officialList?.expires > Date.now()) return officialList.events;
  try {
    const res = await request(OFFICIAL, signal, 'text/html');
    const events = parseOfficial(await res.text());
    officialList = { events, checkedAt: Date.now(), expires: Date.now() + (events.length ? 3600e3 : 10 * 60e3) };
  } catch (e) {
    officialList = { events: officialList?.events || [], error: e.message, checkedAt: Date.now(), expires: Date.now() + 5 * 60e3 };
  }
  return officialList.events;
}
// Pour le dashboard : prochains événements du calendrier officiel.
async function schedule({ force = false } = {}) {
  const events = await official(AbortSignal.timeout(10000), force);
  const now = Date.now();
  return {
    url: OFFICIAL, checkedAt: officialList?.checkedAt, error: officialList?.error || '',
    upcoming: events.filter(e => e.end >= now - DAY).sort((a, b) => a.start - b.start).slice(0, 12),
    total: events.length,
  };
}

// Un tournoi du calendrier officiel absent de la liste BLAST est tenté avec son identifiant probable.
function merge(blast, officialEvents) {
  const byId = new Map(blast.map(t => [t.id, { ...t }])), byName = new Map(blast.map(t => [norm(t.name), t.id]));
  for (const o of officialEvents) {
    const id = byId.has(o.id) ? o.id : byName.get(norm(o.name));
    const info = { start: o.start, end: o.end, location: o.location, prize: o.prize, teams: o.teams, region: o.region };
    if (id) Object.assign(byId.get(id), Object.fromEntries(Object.entries(info).filter(([k, v]) => v && !byId.get(id)[k])));
    else if (EVENT_ID.test(o.id)) byId.set(o.id, { id: o.id, name: o.name, comp: o.comp, edition: editionOf(o.name, o.id), logo: logoOf(o.id), guess: true, ...info });
  }
  return [...byId.values()];
}

// Garde les tournois en cours ou à venir, puis les éditions terminées les plus récentes.
function pick(events, comp, now = Date.now()) {
  const mine = events.filter(t => t.comp === comp);
  const when = t => t.start || (t.edition ? Date.UTC(t.edition, 0, 1) : 0);
  const current = mine.filter(t => t.end ? t.end >= now - 3 * DAY : t.start ? t.start >= now - 7 * DAY : false);
  const rest = mine.filter(t => !current.includes(t)).sort((a, b) => when(b) - when(a) || mine.indexOf(a) - mine.indexOf(b));
  return [...current, ...rest.slice(0, HISTORY[comp])];
}
function instant(value) {
  if (typeof value !== 'string' || !value) return NaN;
  return Date.parse(/[Zz]|[+-]\d\d:?\d\d$/.test(value) ? value : value + 'Z');
}

function offset(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  return match ? Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0) : 0;
}

function broadcast(value) {
  if (typeof value !== 'string') return {};
  try {
    const url = new URL(value), host = url.hostname.replace(/^www\./, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return {};
    if (host === 'twitch.tv') {
      const video = /^\/videos\/(\d{1,20})\/?$/.exec(url.pathname);
      if (video) return { vod: video[1], start: offset(url.searchParams.get('t')) };
      const channel = /^\/([a-z0-9_]{3,25})\/?$/i.exec(url.pathname);
      if (channel) return { login: channel[1].toLowerCase() };
    }
    if (host === 'youtube.com' || host === 'youtu.be') {
      const id = host === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v') || /^\/live\/([\w-]+)$/.exec(url.pathname)?.[1];
      if (/^[\w-]{11}$/.test(id || '')) {
        const start = offset(url.searchParams.get('t'));
        return start ? { youtubeUrl: 'https://youtu.be/' + id + '?t=' + start } : { youtube: id };
      }
    }
  } catch { /* adresse BLAST invalide */ }
  return {};
}

const httpsUrl = v => typeof v === 'string' && /^https:\/\/[^\s"'<>]+$/.test(v) ? v : null;

function toMatch(row, tournament, now) {
  const date = instant(row?.scheduledAt);
  // Un match annoncé avec une seule équipe est gardé : l'adversaire reste « À déterminer ».
  if (!MATCH_ID.test(row?.id || '') || !Number.isFinite(date) || (!row.teamA?.name && !row.teamB?.name)) return null;
  const bestOf = Number(/\bBO(\d+)\b/i.exec(row.type || '')?.[1]) || null;
  const scoreA = Number(row.teamAScore) || 0, scoreB = Number(row.teamBScore) || 0;
  const maps = Array.isArray(row.maps) ? row.maps.filter(Boolean) : [];
  const played = maps.map(m => instant(m.startedAt)).filter(Number.isFinite);
  const ended = maps.map(m => instant(m.endedAt)).filter(Number.isFinite);
  const feed = broadcast(row.metadata?.externalStreamUrl);
  const eventEnd = instant(row.tournament?.endDate);
  const began = played.length ? Math.min(...played) : date;
  const last = ended.length ? Math.max(...ended) : NaN;
  const completed = bestOf ? Math.max(scoreA, scoreB) > bestOf / 2 : (ended.length > 0 && ended.length === maps.length && Number.isFinite(eventEnd) && eventEnd < now);
  const started = (played.length || feed.login) && began <= now;
  const state = completed ? 'done'
    : date > now ? 'upcoming'
    : (Number.isFinite(eventEnd) && eventEnd < now) || began < now - 2 * 3600e3 ? 'unknown'
    : started ? 'live' : 'upcoming';
  const score = state === 'done';
  const team = (item, goals, other) => {
    if (!item?.name) return { name: 'À déterminer', code: 'TBD', logo: null, aliases: [], score: null, win: null };
    const name = norm(item.name), short = String(item.shortName || '').toUpperCase();
    return {
      name: item.name, code: TEAM_CODES[name] || short, logo: httpsUrl(item.logo) || httpsUrl(item.imageUrl) || httpsUrl(item.image) || null,
      aliases: [short, ...(ALIASES[name] || [])].filter(Boolean),
      score: score ? goals : null, win: score ? goals > other : null,
    };
  };
  const page = SITE + '/tournaments/' + tournament.id;
  const info = [tournament.location, tournament.teams ? tournament.teams + ' équipes' : '', tournament.prize].filter(Boolean).join(' · ');
  return {
    raw: 'rl-' + row.id, game: 'rl', comp: tournament.comp, year: yearOf(date),
    event: { key: 'rl-' + tournament.id, name: tournament.name, logo: tournament.logo, ...(info && { info }) },
    league: { slug: tournament.id, name: tournament.name, image: tournament.logo },
    stage: row.stage?.name || row.name || '', startTime: date, state, bestOf,
    teams: [team(row.teamA, scoreA, scoreB), team(row.teamB, scoreB, scoreA)],
    channels: feed.login ? [feed.login] : [],
    feed, duration: Number.isFinite(last) && last > began ? Math.ceil((last - began) / 1000) : null,
    sourceUrl: page,
  };
}

async function readMatches(tournament, signal, force) {
  const cached = memo.get(tournament.id);
  if (!force && cached?.expires > Date.now()) return cached.matches;
  let rows;
  try {
    rows = await (await request(API + tournament.id + '/matches', signal, 'application/json')).json();
  } catch (e) {
    // identifiant deviné depuis le calendrier officiel : pas encore publié chez BLAST
    if (tournament.guess && (e.status === 404 || e.status === 400)) {
      memo.set(tournament.id, { matches: [], expires: Date.now() + 30 * 60e3 });
      return [];
    }
    throw e;
  }
  if (!Array.isArray(rows)) throw new Error('BLAST · format de rencontres inattendu');
  const now = Date.now();
  const matches = rows.map(row => toMatch(row, tournament, now)).filter(Boolean);
  const knownDates = rows.map(row => instant(row?.tournament?.endDate)).filter(Number.isFinite);
  const past = knownDates.length ? Math.max(...knownDates) < now - DAY : tournament.end && tournament.end < now - DAY;
  memo.set(tournament.id, { matches, expires: now + (past ? 12 * 3600e3 : 90e3) });
  if (memo.size > 80) memo.delete(memo.keys().next().value);
  return matches;
}

async function tournaments(signal, force) {
  const [blast, off] = await Promise.allSettled([list(signal, force), official(signal, force)]);
  const events = merge(blast.status === 'fulfilled' ? blast.value : [], off.status === 'fulfilled' ? off.value : []);
  if (!events.length) throw blast.reason || new Error('Calendriers Rocket League indisponibles');
  return { events, warning: blast.status === 'rejected' ? 'BLAST · liste indisponible, calendrier officiel utilisé' : '' };
}

async function matches({ comps, startYear, force = false }) {
  const signal = AbortSignal.timeout(15000);
  const { events, warning } = await tournaments(signal, force);
  const eligible = events.filter(t => !t.edition || t.edition >= startYear);
  const selected = comps.flatMap(comp => pick(eligible, comp));
  const found = [], errors = warning ? [warning] : [], incomplete = [];
  for (let i = 0; i < selected.length; i += 4) {
    const batch = selected.slice(i, i + 4);
    const responses = await Promise.allSettled(batch.map(t => readMatches(t, signal, force)));
    responses.forEach((r, j) => {
      if (r.status === 'fulfilled') found.push(...r.value);
      else {
        errors.push(batch[j].name + ' · calendrier BLAST indisponible');
        incomplete.push(batch[j].id);
      }
    });
  }
  if (selected.length && incomplete.length === selected.length) throw new Error('Calendriers BLAST indisponibles');
  return { matches: [...new Map(found.filter(m => m.year >= startYear).map(m => [m.raw, m])).values()], errors, incomplete };
}

// Logo officiel du tournoi le plus récent de chaque catégorie (cartes du dashboard).
async function logos() {
  const { events } = await tournaments(AbortSignal.timeout(10000), false);
  const out = {};
  for (const comp of Object.keys(HISTORY)) {
    const best = pick(events.filter(t => !t.guess), comp)[0];
    if (best) out[comp] = best.logo;
  }
  return out;
}

function replays(match) {
  const { vod, start, youtube, youtubeUrl } = match.feed;
  if (!vod && !youtube && !youtubeUrl) return [];
  return [{
    lang: '', label: 'Rediffusion du match', src: 'officiel', offsetOnly: vod && start > 0 && !match.duration,
    parts: vod ? [{ v: vod, s: start, e: match.duration ? start + match.duration : null }] : [],
    yt: youtube ? [{ id: youtube, games: [] }] : [], externalUrl: youtubeUrl,
  }];
}

module.exports = { matches, replays, logos, schedule, competition, _test: { parseList, parseOfficial, merge, pick } };
