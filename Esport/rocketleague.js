'use strict';

const { norm, yearOf } = require('./model');

const SITE = 'https://rocketleague.blast.tv';
const API = 'https://api.blast.tv/v2/games/rl/tournaments/';
const EVENT_ID = /^[a-z0-9-]{1,110}$/;
const MATCH_ID = /^[a-z0-9-]{8,70}$/i;
const DAY = 24 * 3600e3;
const HISTORY = { rlopen: 7, rlmajor: 4, rlworld: 2, rlclub: 6, rlewc: 4 };
const TEAM_CODES = { karminecorp: 'KC', gentlemates: 'M8', vitality: 'VIT', ninjasinpyjamas: 'NIP', gengmobil1racing: 'GEN.G', teamfalcons: 'FAL', spacestation: 'SSG', shopifyrebellion: 'SR' };
const memo = new Map();
let tournamentList;

function competition(name) {
  if (/esports world cup|\bewc\b/i.test(name)) return 'rlewc';
  if (/\bclub\b/i.test(name)) return 'rlclub';
  if (/world championship|\bworlds\b/i.test(name)) return 'rlworld';
  if (/\bmajor\b/i.test(name)) return 'rlmajor';
  if (/\b(?:rlcs|regional|open|lcq|tiebreaker)\b/i.test(name)) return 'rlopen';
  return '';
}

async function request(url, signal, accept) {
  const res = await fetch(url, { signal, redirect: 'error', headers: { Accept: accept } });
  if (!res.ok) throw new Error('BLAST · HTTP ' + res.status);
  return res;
}

async function list(signal, force) {
  if (!force && tournamentList?.expires > Date.now()) return tournamentList.events;
  const res = await request(SITE + '/tournaments', signal, 'text/html');
  const html = await res.text();
  const definitions = html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, json] of definitions) {
    let data;
    try { data = JSON.parse(json); } catch { continue; }
    if (data?.['@type'] !== 'ItemList' || !Array.isArray(data.itemListElement)) continue;
    const events = new Map();
    for (const entry of data.itemListElement) {
      const item = entry?.item;
      if (item?.['@type'] !== 'SportsEvent' || typeof item.name !== 'string' || typeof item.url !== 'string') continue;
      const path = item.url.startsWith(SITE + '/tournaments/') ? item.url.slice((SITE + '/tournaments/').length) : '';
      const comp = competition(item.name), edition = /\b(20\d\d)\b/.exec(item.name)?.[1];
      if (comp && EVENT_ID.test(path)) events.set(path, { id: path, name: item.name, comp, edition: Number(edition) });
    }
    if (!events.size && data.itemListElement.length) continue;
    tournamentList = { events: [...events.values()], expires: Date.now() + 10 * 60e3 };
    return tournamentList.events;
  }
  throw new Error('BLAST · liste de tournois indisponible');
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

function toMatch(row, tournament, now) {
  const date = instant(row?.scheduledAt);
  if (!MATCH_ID.test(row?.id || '') || !Number.isFinite(date) || !row.teamA?.name || !row.teamB?.name) return null;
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
    const name = norm(item.name), short = String(item.shortName || '').toUpperCase();
    return {
      name: item.name, code: TEAM_CODES[name] || short, logo: null,
      aliases: name === 'vitality' ? [short, 'Team Vitality'] : [short],
      score: score ? goals : null, win: score ? goals > other : null,
    };
  };
  const page = SITE + '/tournaments/' + tournament.id;
  const logo = page + '/ogimage?view=tournament';
  return {
    raw: 'rl-' + row.id, game: 'rl', comp: tournament.comp, year: yearOf(date),
    event: { key: 'rl-' + tournament.id, name: tournament.name, logo },
    league: { slug: tournament.id, name: tournament.name, image: logo },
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
  const res = await request(API + tournament.id + '/matches', signal, 'application/json');
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('BLAST · format de rencontres inattendu');
  const now = Date.now();
  const matches = rows.map(row => toMatch(row, tournament, now)).filter(Boolean);
  const knownDates = rows.map(row => instant(row?.tournament?.endDate)).filter(Number.isFinite);
  const past = knownDates.length && Math.max(...knownDates) < now - DAY;
  memo.set(tournament.id, { matches, expires: now + (past ? 12 * 3600e3 : 90e3) });
  if (memo.size > 80) memo.delete(memo.keys().next().value);
  return matches;
}

async function matches({ comps, startYear, force = false }) {
  const signal = AbortSignal.timeout(12000);
  const eligible = (await list(signal, force)).filter(t => !t.edition || t.edition >= startYear);
  const selected = comps.flatMap(comp => eligible.filter(t => t.comp === comp).slice(0, HISTORY[comp]));
  const found = [], errors = [], incomplete = [];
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
  if (errors.length && errors.length === selected.length) throw new Error('Calendriers BLAST indisponibles');
  return { matches: [...new Map(found.filter(m => m.year >= startYear).map(m => [m.raw, m])).values()], errors, incomplete };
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

module.exports = { matches, replays };
