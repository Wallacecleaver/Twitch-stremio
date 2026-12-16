'use strict';
const test = require('node:test'), assert = require('node:assert');
const { createSwap, candidates, orderProxies, PROFILES } = require('../lib/swap');
const adState = require('../lib/live-ads');
const settings = require('../lib/settings');
const createReturn = require('../lib/live-ad-return');

const P = [['Luminous EU', 'eu.luminous.dev'], ['Luminous EU 2', 'eu2.luminous.dev'], ['Nadeko', 'twitch-al.nadeko.net'], ['Perfprod EU', 'lb-eu.cdn-perfprod.com'], ['Perfprod NA', 'lb-na.cdn-perfprod.com']].map(([name, h]) => ({ name, url: 'https://' + h + '/live/{channel}' }));

test('ordre : comptes puis anonymes, relais en dernier, fournisseurs alternés', () => {
  const list = candidates(P, p => p.platform !== 'android', null);
  assert.equal(PROFILES.length, 17);
  assert.deepEqual(list.slice(0, 3).map(c => c.key), ['ps4/site/web:compte', 'ps4/site/web', 'android/site/android']);
  assert.ok(list.slice(-P.length).every(c => c.proxy));
  assert.deepEqual(orderProxies(P).slice(0, 3).map(p => p.name), ['Luminous EU', 'Nadeko', 'Perfprod EU']);
});
test('gagnant : direct en tête, relais en deuxième', () => {
  assert.equal(candidates(P, () => false, 'web/site/web')[0].key, 'web/site/web');
  const l = candidates(P, () => false, 'proxy:Nadeko');
  assert.equal(l[0].key, 'ps4/site/web'); assert.equal(l[1].key, 'proxy:Nadeko');
});
test('recherche un par un, délai par candidat, continue après le délai du lecteur', async () => {
  const swap = createSwap({ timeouts: { direct: 30, proxy: 30 } }), seen = [];
  let parallel = 0, max = 0;
  const probe = async c => {
    seen.push(c.key); max = Math.max(max, ++parallel);
    try {
      await new Promise(r => setTimeout(r, seen.length === 1 ? 60 : 5));
      if (seen.length < 3) throw new Error('pub');
      return 'ok';
    } finally { parallel--; }
  };
  assert.equal(await swap.find('k', 1, [], () => false, probe), null);
  const found = await swap.find('k', 1000, [], () => false, probe);
  assert.equal(found.value, 'ok'); assert.equal(seen.length, 3);
});
test('détection des pubs XtraPlus', () => {
  const h = '#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:2026-12-16T10:00:00Z\n';
  for (const body of ['#EXTINF:2.0,Samsung|abcd1234\nhttps://x/a.ts', '#EXTINF:2.0,slate\nhttps://x/a.ts', '#EXT-X-DATERANGE:ID="ad-123",START-DATE="2026-12-16T10:00:00Z",DURATION=30\n#EXTINF:2.0,\nhttps://x/a.ts', '#EXTINF:2.0,live\nhttps://x/ads/a.ts']) assert.equal(adState(h + body), 'active', body);
  assert.equal(adState(h + '#EXTINF:2.0,live\nhttps://x/a.ts'), 'clean');
  assert.equal(adState(h + '#EXT-X-DATERANGE:ID="source-1",X-TV-TWITCH-STREAM-SOURCE="live"\n#EXTINF:2.0,live\nhttps://x/a.ts'), 'clean');
});
test('Swap+ migre vers Swap', () => {
  const c = settings.normalize({ modes: { hd: 'shadow', high: 'swap' } });
  assert.deepEqual(c.modes, { hd: 'swap', high: 'swap' });
  assert.deepEqual(settings.normalize({ adMode: 'shadow' }).modes, { hd: 'swap', high: 'swap' });
  assert.equal(settings.forTier({ ...c, hevc: true }, 'hd').hevc, false);
});
test('retour au flux principal après 3 listes propres', async () => {
  let n = 0;
  const media = s => ({ text: '#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:2026-12-16T10:00:' + String(s).padStart(2, '0') + 'Z\n#EXTINF:2.0,live\nhttps://x/' + s + '.ts' });
  const ret = createReturn(async () => media(10 + 2 * ++n), () => true);
  ret.remember('k', { url: 'u', r: media(10), variant: {} });
  const main = media(40);
  assert.notEqual(await ret.resume('k', main), main);
  assert.notEqual(await ret.resume('k', main), main);
  assert.equal(await ret.resume('k', main), main);
});
