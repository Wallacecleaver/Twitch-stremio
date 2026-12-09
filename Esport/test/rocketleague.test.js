'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

test('les calendriers Rocket League isolent les catégories et lisent les flux BLAST', async t => {
  const { matches, replays } = require('../rocketleague');
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const now = Date.now(), date = minutes => new Date(now + minutes * 60e3).toISOString();
  const teams = {
    teamA: { name: 'Karmine Corp', shortName: 'kcorp' },
    teamB: { name: 'Gentle Mates', shortName: 'gentlemates' },
  };
  const row = (id, when, stream, score = 0, maps = []) => ({
    id, scheduledAt: date(when), type: 'BO5', teamAScore: score, teamBScore: 0, maps,
    ...teams, stage: { name: 'Playoffs' }, tournament: { endDate: date(300) },
    metadata: { externalStreamUrl: stream },
  });
  const events = [
    { name: 'RLCS Club Championship Kick-Off 2026', slug: 'rlcs-club-championship-kick-off-2027' },
    { name: 'RLCS Paris Major 2026', slug: 'rlcs-paris-major-2026' },
    { name: 'Esports World Cup 2026', slug: 'esports-world-cup-2026' },
  ];
  const called = [];
  global.fetch = async value => {
    const url = new URL(value);
    called.push(url);
    if (url.hostname === 'rocketleague.blast.tv') {
      const ld = { '@type': 'ItemList', itemListElement: events.map(e => ({
        item: { '@type': 'SportsEvent', name: e.name, url: 'https://rocketleague.blast.tv/tournaments/' + e.slug },
      })) };
      return new Response('<script type="application/ld+json">' + JSON.stringify(ld) + '</script>');
    }
    return Response.json([
      row('fixture-live', -10, 'https://www.twitch.tv/RLEsports'),
      row('fixture-upcoming', 30, null),
      row('fixture-unknown', -200, null),
      row('fixture-youtube', -60, 'https://www.youtube.com/watch?v=fixtureAbCd', 3),
      row('fixture-vod', -90, 'https://www.twitch.tv/videos/9001?t=1h5m8s', 3, [{ startedAt: date(-90), endedAt: date(-80) }]),
      row('fixture-fake', -60, 'https://twitch.tv.example/videos/9001', 3),
      { ...row('fixture-tbd', 10, null), teamB: null },
    ]);
  };

  const data = await matches({ comps: ['rlclub'], startYear: 2026 });
  assert.deepEqual(data.errors, []);
  assert.equal(called.length, 2);
  assert.equal(called[1].hostname, 'api.blast.tv');
  assert.match(called[1].pathname, /club-championship-kick-off-2027\/matches$/);
  assert(data.matches.every(m => m.game === 'rl' && m.comp === 'rlclub'));
  const by = id => data.matches.find(m => m.raw === 'rl-fixture-' + id);
  assert.equal(by('tbd'), undefined);
  assert.equal(by('upcoming').state, 'upcoming');
  assert.equal(by('unknown').state, 'unknown');
  assert.equal(by('live').state, 'live');
  assert.deepEqual(by('live').channels, ['rlesports']);
  assert.deepEqual(by('live').teams.map(t => [t.code, t.score]), [['KC', null], ['M8', null]]);
  assert.equal(by('youtube').state, 'done');
  assert.equal(replays(by('youtube'))[0].yt[0].id, 'fixtureAbCd');
  assert.deepEqual(replays(by('vod'))[0].parts, [{ v: '9001', s: 3908, e: 4508 }]);
  assert.deepEqual(replays(by('fake')), []);
});
