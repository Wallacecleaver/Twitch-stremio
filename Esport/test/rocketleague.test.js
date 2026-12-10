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
    if (url.hostname === 'www.rocketleague.com') return new Response('<h2>Upcoming events</h2>', { status: 503 });
    if (url.hostname === 'blast.tv') {
      const ld = { '@type': 'ItemList', itemListElement: events.map(e => ({
        item: { '@type': 'SportsEvent', name: e.name, url: 'https://blast.tv/rl/tournaments/' + e.slug },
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
  const api = called.filter(u => u.hostname === 'api.blast.tv');
  assert.equal(api.length, 1);
  assert.match(api[0].pathname, /club-championship-kick-off-2027\/matches$/);
  assert(data.matches.every(m => m.game === 'rl' && m.comp === 'rlclub'));
  const by = id => data.matches.find(m => m.raw === 'rl-fixture-' + id);
  assert.ok(by('live').teams.every(t => t.logo.startsWith('https://assets.blast.tv/images/teams/')), 'logo connu même si BLAST ne le fournit pas');
  assert.equal(by('tbd').teams[1].code, 'TBD'); // adversaire pas encore connu : le match reste affiché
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

test('le calendrier officiel rocketleague.com complète la liste BLAST', () => {
  const { _test, competition } = require('../rocketleague');
  const html = '<h2>Upcoming events</h2><a href="https://blast.tv/rl/tournaments/rlcs-club-championship-kick-off-2027"><h3>RLCS Club Championship Kick-Off 2027</h3>'
    + '<p>24 teams • $300,000 • Copper Box Arena, London</p><p>24 teams • $300,000 • Copper Box Arena, London</p><span>DEC 09 - DEC 13 2026</span></a>'
    + '<h2>Completed events</h2><h3>OCE Tiebreaker 2026</h3><span>OCE</span><p>2 teams • Worlds Qualification • Online</p><span>JUL 26 2026</span>'
    + '<h3>RLCS Club Finale 2027</h3><p>16 teams • $1,000,000 • TBD</p><span>DEC 28 - JAN 03 2028</span>';
  const off = _test.parseOfficial(html);
  assert.deepEqual(off.map(e => [e.id, e.comp, e.section]), [
    ['rlcs-club-championship-kick-off-2027', 'rlclub', 'upcoming'],
    ['oce-tiebreaker-2026', 'rlopen', 'done'],
    ['rlcs-club-finale-2027', 'rlclub', 'done'],
  ]);
  assert.equal(off[0].location, 'Copper Box Arena, London');
  assert.equal(off[0].teams, 24);
  assert.equal(new Date(off[2].start).getUTCFullYear(), 2027);
  const blast = _test.parseList('<a href="/rl/tournaments/rlcs-club-championship-kick-off-2027"><b>RLCS Club Championship Kick-Off 2026</b></a>');
  const merged = _test.merge(blast, off);
  const kick = merged.find(t => t.id === 'rlcs-club-championship-kick-off-2027');
  assert.equal(kick.guess, undefined);
  assert.equal(kick.location, 'Copper Box Arena, London');
  assert.match(kick.logo, /^https:\/\/assets\.blast\.tv\/images\/tournament\/rlcs-club-championship-kick-off-2027/);
  assert.equal(merged.find(t => t.id === 'oce-tiebreaker-2026').guess, true);
  assert.equal(competition('RLCS Club League EU 2027'), 'rlclub');
  assert.equal(competition('RLCS 2026 Kick-Off Weekend'), 'rlclub');
  assert.equal(competition('Esports World Cup 2027'), 'rlewc');
});
