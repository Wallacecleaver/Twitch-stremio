'use strict';

const fs = require('node:fs');
const path = require('node:path');

const cache = new Map();
function page(filename) {
  if (!cache.has(filename)) cache.set(filename, fs.readFileSync(path.join(__dirname, 'pages', filename), 'utf8'));
  return cache.get(filename);
}

const admin = html => html.replace('{{ESPORT}}', () => page('admin.html'))
  .replace('/*{{ESPORT_ADMIN_JS}}*/', () => page('admin-events.js') + '\n' + page('admin.js'));
const config = html => html.replace('/*{{ESPORT_CONFIG_JS}}*/', () => page('config.js'));

module.exports = { admin, config };
