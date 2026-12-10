'use strict';

const fs = require('node:fs');
const path = require('node:path');

const cache = new Map();
function page(filename) {
  if (!cache.has(filename)) cache.set(filename, fs.readFileSync(path.join(__dirname, 'pages', filename), 'utf8'));
  return cache.get(filename);
}

// Vrais logos des jeux : tout fichier assets/games/<jeu>.png (rl, val, lol, fn) est intégré à la page admin.
let logos;
function gameLogos() {
  if (logos === undefined) {
    const dir = path.join(__dirname, 'assets', 'games'), out = {};
    for (const game of ['rl', 'val', 'lol', 'fn']) {
      try { out[game] = 'data:image/png;base64,' + fs.readFileSync(path.join(dir, game + '.png')).toString('base64'); } catch { /* pas de logo : icône par défaut */ }
    }
    logos = 'const ESPORT_LOGOS=' + JSON.stringify(out) + ';';
  }
  return logos;
}

const admin = html => html.replace('{{ESPORT}}', () => page('admin.html'))
  .replace('/*{{ESPORT_ADMIN_JS}}*/', () => gameLogos() + '\n' + page('admin-events.js') + '\n' + page('admin.js'));
const config = html => html.replace('/*{{ESPORT_CONFIG_JS}}*/', () => page('config.js'));

module.exports = { admin, config, gameLogos };
