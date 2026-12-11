const test = require('node:test');
const assert = require('node:assert');
const addon = require('../addon');
const web = require('../web');
const store = require('../../lib/store');
const { createAlerts } = require('../../lib/alerts');

test('l’alerte part une seule fois, quand le tournoi attendu a des matchs', async t => {
  const original = { load: addon.load, peek: store.peek, setKey: store.setKey };
  t.after(() => { addon.load = original.load; store.peek = original.peek; store.setKey = original.setKey; });
  const memory = new Map();
  store.peek = key => memory.get(key);
  store.setKey = async (key, value) => { memory.set(key, value); };
  let matches = [];
  addon.load = async () => ({ matches, errors: [] });
  const sent = [];
  let deliver = false;
  const send = async (id, message) => { sent.push([id, message.tag]); return deliver; };

  assert.ok((await web.setNotify('compte', 'inconnu', true)).error);
  assert.deepStrictEqual((await web.setNotify('compte', 'rlmajor', true)).notify, ['rlmajor']);
  assert.strictEqual(await web.checkNotify(send), 0);
  assert.strictEqual(sent.length, 0, 'rien tant qu’il n’y a pas de match');

  const year = new Date().getUTCFullYear() + 1;
  matches = [{ raw: 'x', game: 'rl', comp: 'rlmajor', year, event: { key: 'm', name: 'RLCS Major ' + year }, startTime: Date.now() + 86400e3, state: 'upcoming', teams: [] }];
  assert.strictEqual(await web.checkNotify(send), 0);
  assert.deepStrictEqual(web.waitingOf('compte'), ['rlmajor'], 'non remise : on retentera');
  deliver = true;
  assert.strictEqual(await web.checkNotify(send), 1);
  assert.deepStrictEqual(web.waitingOf('compte'), []);
  assert.strictEqual(await web.checkNotify(send), 0);
});

test('un compte inconnu ne reçoit rien', async () => {
  const alerts = createAlerts({ scan: async () => new Map(), storage: { peek: () => null, setKey: async () => {} }, telegram: { enabled: false } });
  assert.deepStrictEqual(alerts.reach('x'), { telegram: false, push: 0 });
  assert.strictEqual(await alerts.sendTo('x', { title: 't', body: 'b', path: '/Esport' }), false);
});
