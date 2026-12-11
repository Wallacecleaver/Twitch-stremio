const test = require('node:test');
const assert = require('node:assert');

test('un catalogue entier d’affiches est dessiné, 3 à la fois, sans logo de secours', async () => {
  const { renderArt } = require('../index')._test;
  const S = {};
  let running = 0, peak = 0;
  const draw = i => async () => {
    peak = Math.max(peak, ++running);
    await new Promise(r => setTimeout(r, 2));
    running--;
    if (i === 3) throw new Error('échec');
    return Buffer.from('png' + i);
  };
  const results = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => renderArt(S, 'k' + i, draw(i))));
  assert.strictEqual(results.filter(r => r.status === 'fulfilled' && r.value).length, 39);
  assert.strictEqual(peak, 3);
  assert.ok(await renderArt(S, 'après', draw(99)), 'un échec ne bloque pas la file');
});

test('une affiche dont le dessin complet échoue est servie sans logos, avec la cause au journal', async t => {
  const poster = require('../poster'), addon = require('../addon'), store = require('../../lib/store');
  const original = { match: poster.matchPoster, load: addon.load, byRaw: addon.byRaw, log: store.log };
  t.after(() => { poster.matchPoster = original.match; addon.load = original.load; addon.byRaw = original.byRaw; store.log = original.log; });
  const logs = [];
  store.log = entry => logs.push(entry);
  const match = { raw: 'rl-x', startTime: 1, state: 'done', event: { name: 'E', logo: 'a' }, league: { image: 'b' }, teams: [{ name: 'A', logo: 'c' }, { name: 'B', logo: 'd' }] };
  addon.load = async () => ({ matches: [match] });
  addon.byRaw = () => match;
  poster.matchPoster = async m => {
    if (m.teams[0].logo) throw new Error('image illisible https://exemple.test/secret');
    return Buffer.from('sans-logo');
  };
  let sent;
  const { route } = require('../index');
  await route(['esport', 'poster', 'rl-x.png'], {
    req: { method: 'GET' }, res: {}, base: '/e/k', origin: 'https://x', maintenance: false,
    profile: { enabled: true, comps: ['rlclub'] }, settings: require('../site').clean({ enabled: true, comps: ['rlclub'] }),
    send: (res, code, type, body) => { sent = { code, body: String(body) }; }, json: () => {},
  });
  assert.deepStrictEqual(sent, { code: 200, body: 'sans-logo' });
  assert.strictEqual(logs[0].msg, 'image illisible (adresse)');
});
