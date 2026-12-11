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

test('chaque équipe reçoit les casteurs de sa langue', () => {
  const { channelsFor, rlCovers } = require('../addon')._test;
  for (const code of Object.keys(CHANNELS.TEAM.rl)) assert.ok(rlTeams.TEAMS.some(t => t.code === code), code);
  const S = site.clean({ enabled: true });
  const match = codes => ({ game: 'rl', comp: 'rlclub', state: 'live', channels: ['rlesports'], teams: codes.map(code => ({ code, name: code })) });
  const of = (codes, login) => channelsFor(match(codes), S).find(c => c.login === login);
  assert.strictEqual(of(['TH', 'NRG'], 'rosdri_twitch').lang, 'ES');
  assert.strictEqual(of(['TH', 'NRG'], 'rosdri_twitch').role, 'Officiel');
  assert.strictEqual(of(['TH', 'NRG'], 'rxiirl').team, 'TH');
  assert.strictEqual(of(['FUR', 'NRG'], 'dudsmelow').lang, 'PT');
  assert.ok(of(['KC', 'NRG'], 'kamet0') && of(['KC', 'NRG'], 'rocketbaguette').home);
  assert.strictEqual(of(['VIT', 'NRG'], 'fuury_off').team, 'VIT');
  assert.ok(!of(['NRG', 'SSG'], 'rosdri_twitch'), 'pas de cast espagnol sans équipe espagnole');
  assert.ok(rlCovers(match(['TH', 'NRG']), of(['TH', 'NRG'], 'rosdri_twitch'), 'RLCS en directo'));
  assert.ok(!rlCovers(match(['TH', 'NRG']), of(['TH', 'NRG'], 'rosdri_twitch'), 'RLCS KC vs VIT'));
});

test('le mapping s’applique dès l’heure prévue, même avant que BLAST passe le match en direct', () => {
  const { rlCovers } = require('../addon')._test;
  const at = minutes => ({ game: 'rl', state: 'upcoming', startTime: Date.now() + minutes * 60e3, channels: [] });
  const official = { login: 'rocketleague', role: 'Officiel' };
  assert.ok(rlCovers(at(-10), official, 'RLCS Kick-Off'));
  assert.ok(!rlCovers(at(60), official, 'RLCS Kick-Off'));
});

test('les rediffs Rocket League ajoutent les archives Twitch des casteurs', async t => {
  const tw = require('../twitch');
  const { replaysOf, replaySources } = require('../addon')._test;
  const original = tw.archives;
  t.after(() => { tw.archives = original; });
  const start = Date.now() - 3 * 3600e3;
  const vod = (id, title) => [{ id, title, start: start - 3600e3, len: 3 * 3600 }];
  tw.archives = async login => ({
    rocketleague: vod('1', 'RLCS Kick-Off Day 3'), rlesports: vod('2', 'RLCS Kick-Off Day 3'),
    rosdri_twitch: vod('3', 'RLCS en directo'), kamet0: vod('4', 'just chatting'), squeezie: vod('5', 'RLCS'),
  })[login] || [];
  const m = { raw: 'rl-test-replay', game: 'rl', comp: 'rlclub', state: 'done', startTime: start, bestOf: 5, channels: ['rocketleague'], feed: {}, teams: [{ code: 'TH', name: 'Team Heretics' }, { code: 'KC', name: 'Karmine Corp' }] };
  const reps = await replaysOf(m, site.clean({ enabled: true }), null);
  assert.deepStrictEqual(reps.flatMap(r => r.parts.map(p => p.v)).sort(), ['1', '3'], 'chaîne du match et cast espagnol ; ni la secondaire, ni un hors-sujet, ni un co-streamer sans lien');
  const shown = replaySources({ lang: 'FR' }, reps, () => 'u');
  assert.ok(shown.some(s => s.title.includes('Rosdri')), 'le cast de la langue d’une équipe reste visible');
});

test('la page /Esport ne met en avant que la saison en cours', async t => {
  const addon = require('../addon'), web = require('../web'), tw = require('../twitch');
  const original = { load: addon.load, avatars: tw.avatars };
  t.after(() => { addon.load = original.load; tw.avatars = original.avatars; });
  const day = 86400e3, now = Date.now(), year = new Date(now).getUTCFullYear() + (new Date(now).getUTCMonth() >= 10 ? 1 : 0);
  const match = (comp, name, offset, state, team) => ({ raw: comp + offset, game: 'rl', comp, year: year - 1, event: { key: comp + name, name, logo: 'https://x/a.png' }, startTime: now + offset * day, state, teams: [{ name: team, code: 'X', logo: 'https://x/l.png' }] });
  addon.load = async () => ({ errors: [], matches: [
    match('rlworld', 'RLCS World Championship ' + (year - 1), -90, 'done', 'Ancienne'),
    match('rlclub', 'RLCS Club Championship Kick-Off ' + year, 1, 'upcoming', 'Karmine Corp'),
  ] });
  tw.avatars = async () => ({});
  const cards = await web.overview('rl');
  assert.strictEqual(cards.season, year);
  assert.deepStrictEqual(Object.keys(cards.comps), ['rlclub']);
  const worlds = await web.teams('rlworld');
  assert.strictEqual(worlds.teams.length, 24);
  assert.ok(!worlds.teams.some(x => x.name === 'Ancienne') && worlds.note);
});
