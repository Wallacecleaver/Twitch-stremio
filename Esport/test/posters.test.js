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
