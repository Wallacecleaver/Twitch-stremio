'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { parisToMs } = require('../model');

test('interprète les heures locales de Paris et préserve les heures avec fuseau', () => {
  assert.equal(parisToMs('2027-01-15T20:00'), Date.parse('2027-01-15T19:00Z'));
  assert.equal(parisToMs('2027-07-15T20:00'), Date.parse('2027-07-15T18:00Z'));
  assert.equal(parisToMs('2027-03-28T02:30'), null);
  assert.equal(parisToMs('2027-10-31T02:30'), Date.parse('2027-10-31T01:30Z'));
  assert.equal(parisToMs('2027-10-31T02:30+01:00'), Date.parse('2027-10-31T01:30Z'));
});

test('cherche les matchs, isole les pannes de calendrier et vérifie les titres Twitch', async t => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twitchio-esport-'));
  process.env.DATA_DIR = dataDir;
  t.after(() => fs.rmdirSync(dataDir));
  Object.assign(process.env, {
    VAL_API: 'https://esports-api.service.valorantesports.com/persisted/val',
    LOL_API: 'https://esports-api.lolesports.com/persisted/gw',
    OSIRION_API: 'https://fnapi.osirion.gg', TW_GQL: 'https://gql.twitch.tv/gql',
  });
  const now = Date.now(), hour = 3600e3;
  const when = hours => new Date(now + hours * hour).toISOString();
  const response = data => Response.json({ data });
  const match = (id, hours, state, teams = ['KC', 'FNC']) => ({
    type: 'match', startTime: when(hours), state, blockName: 'Play-offs',
    match: { id, teams: teams.map(code => ({ code, name: { KC: 'Karmine Corp', FNC: 'Fnatic', VIT: 'Vitality', M8: 'Gentle Mates' }[code] })) },
  });
  const events = {
    emea: [match('101', -1, 'inProgress'), match('102', -42, 'completed'), match('103', 2, 'cancelled'), { ...match('104', 5, 'unstarted'), startTime: 'invalid' }],
    lfl: [match('301', 48, 'unstarted', ['M8', 'VIT'])],
  };
  let outage = false;
  const queries = [];
  global.fetch = async (input, options) => {
    const url = new URL(input);
    queries.push(url);
    if (url.pathname.endsWith('getLeagues')) {
      const lol = url.hostname.includes('lolesports');
      return response({ leagues: lol ? [{ id: 'lfl', slug: 'lfl', name: 'La Ligue Française' }] : [{ id: 'emea', slug: 'vct_emea', name: 'VCT EMEA' }] });
    }
    if (url.pathname.endsWith('getTournamentsForLeague')) {
      const lastYear = new Date(now).getUTCFullYear() - 1;
      return response({ leagues: [{ tournaments: [{ slug: 'lfl_' + lastYear + '_summer', startDate: lastYear + '-06-01', endDate: lastYear + '-08-01' }] }] });
    }
    if (url.pathname.endsWith('getSchedule')) {
      const league = url.searchParams.get('leagueId');
      if (url.searchParams.get('pageToken')) {
        if (outage) return new Response('', { status: 503 });
        return response({ schedule: { pages: { older: 'repeat-token' }, events: [match('105', -50, 'completed')] } });
      }
      return response({ schedule: { events: events[league], pages: league === 'emea' ? { older: 'repeat-token' } : {} } });
    }
    if (url.hostname === 'fnapi.osirion.gg') {
      const region = url.searchParams.get('region');
      if (outage && region === 'ONSITE') return new Response('', { status: 502 });
      const onsite = region === 'ONSITE';
      return Response.json({ success: true, tournaments: [{
        eventId: onsite ? 'event_world' : 'event_fncs_major',
        regions: [region], displayData: { longFormatTitle: onsite ? 'FNCS Global Championship' : 'FNCS Major 1' },
        eventWindows: [{ eventWindowId: region + '_finale', beginTime: when(5), endTime: when(8) }],
      }] });
    }
    if (url.hostname === 'gql.twitch.tv') {
      const query = JSON.parse(options.body).query;
      const titles = { valorant: 'VCT EMEA', valorant_emea: 'VCT Americas', gotaga: 'VCT EMEA ranked', kamet0: 'KC vs Fnatic · VCT EMEA' };
      return response(Object.fromEntries([...query.matchAll(/(c\d+): user\(login: "([\w]+)"\)/g)].map(([, alias, login]) => [
        alias, { displayName: login, stream: titles[login] && { title: titles[login], viewersCount: 123, game: { displayName: 'VALORANT' } } },
      ])));
    }
    throw new Error('URL inattendue : ' + url.hostname + url.pathname);
  };

  const app = require('../addon');
  app.reset();
  const comps = ['emea', 'lfl', 'fnmajor', 'fnworld'];
  const base = require('../site').load();
  const settings = { ...base, comps, startYear: 2020, feat: { ...base.feat, discover: false, posters: false } };
  const profile = { comps, teams: ['FNC'], lang: 'all', score: false };
  const origin = 'http://example.test';
  const data = await app.load(settings);
  assert.deepEqual(data.sources.map(s => s.game), ['Valorant', 'League of Legends', 'Fortnite']);
  const ids = data.matches.map(m => m.raw);
  assert(ids.includes('105'), 'garde les matchs des pages précédentes');
  assert(ids.includes('301'), 'ajoute la LFL');
  assert(!ids.includes('103') && !ids.includes('104'), 'ignore une annulation et une date invalide');
  assert.match(data.matches.find(m => m.raw === '301').event.name, /^La Ligue Française \d{4}$/);
  assert.equal(queries.filter(u => u.searchParams.has('pageToken')).length, 1, 'ne répète pas un jeton de pagination');
  assert(app.catalogs(settings, profile).some(c => c.id === 'val-c-lfl'));

  const search = new URLSearchParams({ search: 'Karmine Corp vs Fnatic', genre: 'Valorant', skip: '1' });
  const results = await app.catalog('movie', 'val-find', settings, profile, origin, search);
  assert.deepEqual(results.map(m => m.id), ['val:m:102', 'val:m:105']);
  const filtered = await app.catalog('movie', 'val-live', settings, profile, origin, new URLSearchParams({ genre: 'League of Legends' }));
  assert.deepEqual(filtered.map(m => m.id), ['val:m:301']);

  const streams = await app.streams('val:m:101', settings, profile, { playbackUrl: login => origin + '/' + login });
  assert.deepEqual(streams.map(s => s.url).sort(), [origin + '/kamet0', origin + '/valorant']);
  outage = true;
  const degraded = await app.load(settings, { force: true });
  assert(degraded.matches.some(m => m.raw === '105'), 'conserve les matchs d’une page en panne');
  assert(degraded.matches.some(m => m.raw === 'fn-EU_finale'), 'la région EU répond toujours');
  assert(degraded.matches.some(m => m.raw === 'fn-ONSITE_finale'), 'conserve la région ONSITE en cache');
  assert(degraded.matches.some(m => m.raw === '301'), 'la LFL est indépendante');
  assert.equal(degraded.sources.find(s => s.game === 'Fortnite').stale, true);
  assert(degraded.errors.some(e => e.includes('ONSITE')));
  assert(degraded.errors.some(e => e.includes('page précédente')));
});
