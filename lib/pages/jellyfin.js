'use strict';

const manifest = document.getElementById('manifest');
const selection = document.getElementById('selection');
const m3u = document.getElementById('m3u');
const xmltv = document.getElementById('xmltv');
const test = document.getElementById('test');
const status = document.getElementById('status');
const profileState = document.getElementById('profile-state');
const monitor = document.getElementById('monitor');
const preview = document.getElementById('channels');
const search = document.getElementById('search-channels');
const searchEmpty = document.getElementById('search-empty');
const boxes = [...document.querySelectorAll('input[name=liste]')];
const copyButtons = [...document.querySelectorAll('[data-copy]')];
let verification;

function message(element, value, state = '') {
  element.textContent = value;
  element.dataset.state = state;
}

function profileId(value) {
  if (/^[A-Za-z0-9_-]{16,40}$/.test(value)) return value;
  try {
    const url = new URL(value, location.origin);
    if (!['http:', 'https:', 'stremio:'].includes(url.protocol)) return '';
    return /^\/u\/([A-Za-z0-9_-]{16,40})\/manifest\.json\/?$/.exec(url.pathname)?.[1] || '';
  } catch { return ''; }
}

function resetMonitor() {
  monitor.hidden = true;
  preview.hidden = false;
  searchEmpty.hidden = true;
  search.value = '';
  preview.replaceChildren();
}

function update() {
  verification?.abort();
  verification = null;
  message(status, '');
  resetMonitor();

  const value = manifest.value.trim();
  const id = profileId(value);
  const invalid = !!value && !id;
  const lists = boxes.filter(box => box.checked).map(box => box.value);
  const ready = !!id && lists.length > 0;
  manifest.setAttribute('aria-invalid', String(invalid));
  if (invalid) message(selection, 'Colle le lien d’un profil enregistré, de la forme …/u/…/manifest.json.', 'error');
  else if (!lists.length) message(selection, 'Sélectionne au moins une liste.', 'error');
  else message(selection, '');
  message(profileState, ready ? 'Liens prêts' : id ? 'Liste requise' : 'Profil requis', ready ? 'success' : '');

  const base = location.origin + '/u/' + id + '/Jellyfin/';
  const query = '?listes=' + lists.join(',');
  const placeholder = lists.length ? 'En attente du profil' : 'Aucune liste sélectionnée';
  m3u.value = ready ? base + 'playlist.m3u' + query : '';
  xmltv.value = ready ? base + 'guide.xml' + query : '';
  m3u.placeholder = xmltv.placeholder = placeholder;
  for (const control of [m3u, xmltv, test, ...copyButtons]) control.disabled = !ready;
}

manifest.addEventListener('input', update);
boxes.forEach(box => box.addEventListener('change', update));
document.getElementById('paste').addEventListener('click', async () => {
  try {
    const value = (await navigator.clipboard.readText()).trim();
    if (!value) return message(selection, 'Ton presse-papiers est vide.', 'error');
    manifest.value = value;
    update();
  } catch {
    message(selection, 'Colle ton lien directement dans le champ.', 'error');
  } finally { manifest.focus(); }
});

copyButtons.forEach(button => button.addEventListener('click', async () => {
  const field = document.getElementById(button.dataset.copy);
  try { await navigator.clipboard.writeText(field.value); }
  catch {
    field.select();
    if (!document.execCommand?.('copy')) return message(status, 'L’adresse est sélectionnée. Tu peux la copier manuellement.', 'error');
  }
  message(status, field === m3u ? 'Adresse M3U copiée.' : 'Adresse XMLTV copiée.', 'success');
}));

const platforms = [...document.querySelectorAll('[data-platform]')];
platforms.forEach(button => button.addEventListener('click', () => {
  for (const option of platforms) {
    const selected = option === button;
    option.setAttribute('aria-pressed', String(selected));
    document.getElementById(option.getAttribute('aria-controls')).hidden = !selected;
  }
}));

const searchText = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
search.addEventListener('input', () => {
  const query = searchText(search.value.trim());
  let visible = false;
  for (const row of preview.children) {
    row.hidden = !row.dataset.name.includes(query);
    if (!row.hidden) visible = true;
  }
  preview.hidden = !visible;
  searchEmpty.hidden = visible;
});

async function load(url, signal) {
  const response = await fetch(url, { signal });
  const body = await response.text();
  if (!response.ok) {
    const detail = response.headers.get('content-type')?.startsWith('text/plain') ? body.trim() : '';
    throw new Error(detail.slice(0, 180) || 'Erreur HTTP ' + response.status + '.');
  }
  return body;
}

function renderChannels(playlist, guide) {
  const doc = new DOMParser().parseFromString(guide, 'application/xml');
  if (!playlist.startsWith('#EXTM3U') || doc.documentElement.localName !== 'tv') throw new Error('Format de liste ou de guide inattendu.');

  const names = new Map([...doc.querySelectorAll('tv > channel')].map(channel => [
    channel.getAttribute('id'), channel.querySelector('display-name')?.textContent,
  ]));
  const currentProgrammes = new Map();
  const now = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  for (const programme of doc.querySelectorAll('tv > programme')) {
    if (programme.getAttribute('start')?.slice(0, 14) <= now && now < programme.getAttribute('stop')?.slice(0, 14)) {
      currentProgrammes.set(programme.getAttribute('channel'), programme.querySelector('title')?.textContent);
    }
  }

  const channels = new Map();
  for (const line of playlist.split(/\r?\n/)) {
    if (!line.startsWith('#EXTINF:')) continue;
    const id = /\btvg-id="([^"]+)"/.exec(line)?.[1];
    if (id) channels.set(id, /\btvg-name="([^"]+)"/.exec(line)?.[1] || id);
  }
  const rows = document.createDocumentFragment();
  let unmatched = 0;
  for (const [id, name] of channels) {
    if (!names.has(id)) unmatched++;
    const item = document.createElement('li');
    const label = document.createElement('strong');
    const programme = document.createElement('span');
    label.textContent = names.get(id) || name;
    programme.textContent = currentProgrammes.get(id) || 'Programme indisponible';
    item.dataset.name = searchText(label.textContent + ' ' + id);
    label.title = label.textContent;
    programme.title = programme.textContent;
    item.append(label, programme);
    rows.append(item);
  }
  preview.replaceChildren(rows);
  monitor.hidden = !channels.size;
  if (!channels.size) return message(status, 'Les adresses répondent. Les listes choisies ne contiennent aucune chaîne pour le moment.');
  const count = channels.size === 1 ? '1 chaîne trouvée' : channels.size + ' chaînes trouvées';
  const coverage = unmatched ? unmatched + ' sans guide.' : 'Guide associé.';
  message(status, count + '. ' + coverage, unmatched ? '' : 'success');
}

test.addEventListener('click', async () => {
  const controller = verification = new AbortController();
  test.disabled = true;
  resetMonitor();
  message(status, 'Vérification en cours…');
  try {
    const playlist = await load(m3u.value, controller.signal);
    const guide = await load(xmltv.value, controller.signal);
    if (!controller.signal.aborted) renderChannels(playlist, guide);
  } catch (error) {
    if (!controller.signal.aborted) message(status, 'Vérification impossible. ' + error.message, 'error');
  } finally {
    if (verification === controller) {
      verification = null;
      test.disabled = false;
    }
  }
});

const transferredProfile = new URLSearchParams(location.hash.slice(1)).get('profil');
if (transferredProfile) {
  manifest.value = transferredProfile;
  history.replaceState(null, '', location.pathname + location.search);
}
update();
