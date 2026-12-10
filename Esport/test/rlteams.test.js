const test = require('node:test');
const assert = require('node:assert');
const rlTeams = require('../rlteams');
const CHANNELS = require('../channels');
const site = require('../site');

test('les 24 équipes du circuit ont un code unique, une région et un logo', () => {
  assert.strictEqual(rlTeams.TEAMS.length, 24);
  assert.strictEqual(new Set(rlTeams.TEAMS.map(t => t.code)).size, 24);
  assert.strictEqual(new Set(rlTeams.TEAMS.map(t => t.id)).size, 24);
  for (const t of rlTeams.TEAMS) {
    assert.ok(rlTeams.REGIONS.includes(t.region), t.name);
    assert.match(rlTeams.logoUrl(t.id), /^https:\/\/assets\.blast\.tv\/images\/teams\//);
  }
  assert.strictEqual(rlTeams.find('FaZe Clan').code, 'FAZE');
  assert.strictEqual(rlTeams.find('TEAM VITALITY').code, 'VIT');
  assert.strictEqual(rlTeams.find('Inconnue'), null);
  assert.strictEqual(rlTeams.logoUrl('123'), null);
});

test('les anciens pseudos Rocket League sont corrigés sans doublon', () => {
  const S = site.clean({ channelsV: 2, channels: [
    { login: 'fuury', label: 'Fuury', lang: 'FR', game: 'rl', off: true },
    { login: 'retals', game: 'rl' }, { login: 'retalsrl', game: 'rl' },
    { login: 'rosdri', game: 'rl' }, { login: 'chiefbeef', game: 'rl' },
  ] });
  assert.deepStrictEqual(S.channels.map(c => c.login), ['fuury_off', 'retalsrl', 'chiefbeef_rl']);
  const rl = site.channelsAll(S).filter(c => c.game === 'rl').map(c => c.login);
  assert.strictEqual(new Set(rl).size, rl.length);
  assert.ok(site.channelsAll(S).find(c => c.login === 'fuury_off').off, 'une chaîne désactivée le reste');
  assert.ok(!CHANNELS.some(c => ['fuury', 'retals', 'chiefbeef', 'rosdri'].includes(c.login)));
});

test('mapping des lives Rocket League avec un match', () => {
  const { rlCovers } = require('../addon')._test;
  const match = (channels = []) => ({ game: 'rl', state: 'live', channels });
  const official = login => ({ login, role: 'Officiel' });
  const title = 'RLCS 2027 Kick-Off - Day 3';
  // chaîne du match connue : la française suit le flux principal, pas le secondaire
  assert.ok(rlCovers(match(['rocketleague']), official('rocketbaguette'), title));
  assert.ok(!rlCovers(match(['rlesports']), official('rocketbaguette'), title));
  assert.ok(!rlCovers(match(['rlesports']), official('rocketleague'), title));
  // chaîne inconnue : les officiels sont proposés, sauf titre annonçant une autre affiche
  assert.ok(rlCovers(match(), official('rocketleague'), title));
  assert.ok(!rlCovers(match(), official('rocketleague'), 'RLCS : NRG vs FUT'));
  assert.ok(!rlCovers(match(), official('rocketleague'), 'Rerun of the best goals'));
  // casteur d'une équipe du match
  assert.ok(rlCovers(match(['rlesports']), { login: 'kamet0', role: 'Co-stream', team: 'KC' }, 'on regarde ça'));
  assert.ok(!rlCovers({ game: 'lol', state: 'live' }, { team: 'KC' }, 'x'));
  assert.ok(!rlCovers({ game: 'rl', state: 'upcoming' }, { team: 'KC' }, 'x'));
});
