'use strict';

const site = require('./site');
const prefs = require('./prefs');
const pages = require('./pages');
const seal = require('../lib/seal');
const store = require('../lib/store');

const PREFIX = 'val:';
const CATALOG = /^val-(?:live|team|replays|find|c-[a-z]+)$/;
const MATCH = /^val:m:[\w-]{1,120}$/;
const EVENT = /^val:e:[\w-]{1,120}$/;
const TOKEN = /^[\w-]{1,2048}\.m3u8$/;
const NO_STORE = { 'Cache-Control': 'no-store' };
const adminBodyLimit = 256 * 1024;
const artCache = new Map(), artJobs = new Map();
let artSettings;

// 3 affiches dessinées à la fois ; les autres attendent leur tour (Stremio les demande toutes d'un coup).
let artRunning = 0;
const artQueue = [];
const artSlot = () => new Promise(resolve => { if (artRunning < 3) { artRunning++; resolve(); } else artQueue.push(resolve); });
const artRelease = () => { const next = artQueue.shift(); if (next) next(); else artRunning--; };

function renderArt(settings, key, draw) {
  if (artSettings !== settings) {
    artSettings = settings;
    artCache.clear();
  }
  const cached = artCache.get(key);
  if (cached?.expires > Date.now()) return cached.png;
  const active = artJobs.get(key);
  if (active?.settings === settings) return active.promise;
  if (artJobs.size >= 200) return null; // file pleine
  const jobKey = active ? Symbol(key) : key;
  const promise = artSlot().then(() => draw().finally(artRelease)).then(png => {
    if (artSettings === settings && png.length <= 384 * 1024) {
      if (artCache.size >= 120) artCache.delete(artCache.keys().next().value);
      artCache.set(key, { png, expires: Date.now() + 5 * 60e3 });
    }
    return png;
  }).finally(() => artJobs.delete(jobKey));
  artJobs.set(jobKey, { settings, promise });
  return promise;
}

function options(S, profile) {
  const comps = S.comps.filter(id => !profile?.comps || profile.comps.includes(id));
  return S.enabled && profile?.enabled && comps.length ? { ...profile, comps } : null;
}

function config() {
  const S = site.load();
  const teams = require('./teams');
  const competitions = prefs.COMPS.filter(c => S.comps.includes(c.id));
  const games = new Set(competitions.map(c => c.game || 'val'));
  const defaults = [...(games.has('val') && !S.teams ? teams : []), ...(games.has('lol') ? teams.LEC : []), ...(games.has('rl') ? teams.RL : [])];
  const custom = S.teams?.filter(t => !t.games.length || t.games.some(g => games.has(g))) || [];
  const structures = games.has('fn') ? S.fortnite.structures : [];
  return {
    enabled: S.enabled,
    defaults: prefs.DEFAULTS,
    competitions: competitions.map(c => ({ ...c, name: S.compMeta[c.id]?.name || c.name })),
    teams: [...new Set([...custom, ...defaults, ...structures].map(t => t.name))],
  };
}

function extendManifest(mf, profile) {
  const S = site.load(), cfg = options(S, profile);
  if (!cfg) return;
  const addon = require('./addon');
  const catalogs = addon.catalogs(S, cfg);
  mf.types = [...mf.types, 'movie'];
  mf.idPrefixes = [...mf.idPrefixes, PREFIX];
  mf.catalogs.push(...catalogs);
}

function adminSettings() {
  const S = site.load();
  return { settings: S, competitions: prefs.COMPS, channels: site.channelsAll(S) };
}

async function admin(action, input) {
  if (action === 'settings') {
    if (input !== undefined) await site.save(input);
    return adminSettings();
  }
  if (action === 'calendar' && input !== undefined) {
    const data = await require('./addon').load(site.load(), { force: true });
    const totals = data.matches.reduce((acc, m) => { acc[m.comp] = (acc[m.comp] || 0) + 1; return acc; }, {});
    const S = site.load(), rlOn = S.comps.some(id => prefs.COMPS.find(c => c.id === id)?.game === 'rl');
    const official = rlOn ? await require('./rocketleague').schedule({ force: true }).catch(() => null) : null;
    return { totals, errors: data.errors, stale: data.stale, sources: data.sources, official };
  }
  if (action === 'logos') {
    const [riot, rocket] = await Promise.all([require('./valorant').logos(), require('./rocketleague').logos()].map(p => p.catch(() => ({}))));
    return { logos: { ...riot, ...rocket } };
  }
  if (action === 'osirion') {
    const fn = require('./fortnite');
    if (input?.action === 'test') return fn.test();
    if (input?.action === 'save') {
      await fn.setKey(input.key);
      require('./addon').reset();
    }
    return fn.keyInfo();
  }
  return { error: 'Action Esport inconnue.' };
}

// Cause d'une affiche en échec, lisible dans le journal du dashboard (adresses retirées).
const logArt = (file, message) => store.log({ k: 'erreur', ou: 'Esport · affiche ' + String(file).slice(0, 60), msg: String(message || 'erreur').replace(/https?:\/\/\S+/g, '(adresse)').slice(0, 160) });
const withoutLogos = m => ({ ...m, event: { ...m.event, logo: null }, league: { ...m.league, image: null }, teams: m.teams.map(t => ({ ...t, logo: null })) });

function readParts(ticket, base) {
  if (!seal.available() || !TOKEN.test(ticket)) return null;
  const plain = seal.open(ticket.slice(0, -5));
  if (!plain) return null;
  try {
    const { kind, scope, expires, parts } = JSON.parse(plain);
    if (kind === 'esport-replay' && scope === base && expires > Date.now() && Array.isArray(parts) && parts.length && parts.length <= 8) return parts;
  } catch { /* jeton invalide */ }
  return null;
}

async function route(seg, { req, res, profile, base, origin, maintenance, send, json, twitchVideo, settings }) {
  const [resource, type, filename = ''] = seg;
  const id = filename.replace(/\.json$/, '');
  const catalog = resource === 'catalog' && id.startsWith('val-');
  const meta = resource === 'meta' && id.startsWith(PREFIX);
  const stream = resource === 'stream' && id.startsWith(PREFIX);
  if (!catalog && !meta && !stream && resource !== 'esport') return false;

  const S = settings || site.load(), cfg = base && options(S, profile);
  const result = payload => {
    json(res, payload, NO_STORE);
    return true;
  };
  const reply = (code, type, body, headers = NO_STORE) => {
    send(res, code, type, body, headers);
    return true;
  };
  const empty = () => result(catalog ? { metas: [] } : meta ? { meta: null } : { streams: [] });
  const unavailable = () => reply(404, 'text/plain; charset=utf-8', 'Contenu Esport indisponible');
  if (!cfg || maintenance || !['GET', 'HEAD'].includes(req.method)) return resource === 'esport' ? unavailable() : empty();

  try {
    const addon = require('./addon'), artBase = origin + base + '/esport';
    const validMatch = MATCH.test(id) && (type === 'movie' || type === 'series');
    if (catalog) {
      if (!CATALOG.test(id) || !addon.catalogs(S, cfg).some(c => c.id === id && c.type === type)) return empty();
      const extras = seg.length === 4 ? new URL(req.url, 'http://x').pathname.split('/').filter(Boolean).pop() : '';
      return result({ metas: await addon.catalog(type, id, S, cfg, artBase, new URLSearchParams(extras.replace(/\.json$/, ''))) });
    }
    if (meta) {
      if (!(type === 'movie' && validMatch) && !(type === 'series' && EVENT.test(id))) return empty();
      return result({ meta: await addon.meta(type, id, S, cfg, artBase) });
    }
    if (stream) {
      if (!validMatch) return empty();
      const streams = await addon.streams(id, S, cfg, {
        playbackUrl: login => origin + base + '/p/' + login + '.m3u8',
        replayUrl: parts => seal.available() ? artBase + '/replay/' + seal.seal(JSON.stringify({ kind: 'esport-replay', scope: base, expires: Date.now() + 6 * 3600e3, parts: parts.slice(0, 8) })) + '.m3u8' : '',
      });
      return result({ streams: streams.filter(s => s.url || s.ytId || s.externalUrl) });
    }
    if (type === 'replay' && seg.length === 3 && S.feat.replays) {
      const parts = readParts(filename, base);
      if (!parts) return unavailable();
      return reply(200, 'application/vnd.apple.mpegurl', await require('./replay').playlist(parts, twitchVideo));
    }
    if (addon.posterOn(S) && ['poster', 'thumb', 'bg'].includes(type)) {
      const poster = require('./poster');
      let render, plain; // plain : la même affiche sans aucun logo, si le dessin complet échoue
      if (type === 'poster' && filename === 'event' && /^[\w-]{1,120}\.png$/.test(seg[3] || '') && seg.length === 4) {
        const event = await addon.eventByKey(S, cfg, seg[3].slice(0, -4));
        if (event) {
          const comp = addon.COMPS[event.comp];
          render = () => renderArt(S, ['event', event.key, event.matches.length, event.live].join(':'), () =>
            poster.eventPoster({ name: event.event.name, year: event.year, comp: S.compMeta[event.comp]?.name || comp.label, game: comp.game || 'val', logo: S.compMeta[event.comp]?.logo || event.event.logo, count: event.matches.length, live: event.live }));
          plain = () => poster.eventPoster({ name: event.event.name, year: event.year, comp: comp.label, game: comp.game || 'val', count: event.matches.length, live: event.live });
        }
      } else if (seg.length === 3 && /^[\w-]{1,120}\.png$/.test(filename)) {
        const match = addon.byRaw(await addon.load(S, { comps: cfg.comps }), filename.slice(0, -4));
        if (match) {
          const spoil = type === 'poster' && cfg.score;
          const key = [type, match.raw, match.startTime, match.state, spoil].join(':');
          const draw = m => {
            if (type === 'poster') return poster.matchPoster(m, { spoil });
            return type === 'thumb' ? poster.matchThumb(m) : poster.matchBackground(m);
          };
          render = () => renderArt(S, key, () => draw(match));
          plain = () => draw(withoutLogos(match));
        } else logArt(filename, 'match introuvable dans le calendrier');
      }
      if (render) {
        let png;
        try { png = await render(); } catch (e) {
          logArt(seg.length === 4 ? seg[3] : filename, e.message);
          return reply(200, 'image/png', await plain(), NO_STORE);
        }
        if (png) return reply(200, 'image/png', png, { 'Cache-Control': 'private, max-age=300' });
        return reply(302, 'text/plain', '', { Location: '/logo.png', ...NO_STORE });
      }
    }
    return unavailable();
  } catch (e) {
    if (resource === 'esport' && ['poster', 'thumb', 'bg'].includes(type)) logArt(filename, e.message);
    else store.log({ k: 'erreur', ou: 'Esport · ' + (resource === 'esport' ? 'média' : resource), msg: 'Source indisponible' });
    return resource === 'esport' ? reply(502, 'text/plain; charset=utf-8', 'Média Esport indisponible') : empty();
  }
}

module.exports = { config, extendManifest, admin, adminBodyLimit, route, pages, _test: { renderArt } };
