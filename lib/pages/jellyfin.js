'use strict';

const manifest = document.getElementById('manifest');
const selection = document.getElementById('selection');
const m3u = document.getElementById('m3u');
const xmltv = document.getElementById('xmltv');
const test = document.getElementById('test');
const status = document.getElementById('status');
const profileState = document.getElementById('profile-state');
const monitor = document.getElementById('monitor');
const monitorTitle = document.getElementById('monitor-title');
const guideSource = document.getElementById('guide-source');
const guideWindow = document.getElementById('guide-window');
const guideBoard = document.getElementById('guide-board');
const guideTimes = document.getElementById('guide-times');
const guideDetail = document.getElementById('guide-detail');
const preview = document.getElementById('channels');
const search = document.getElementById('search-channels');
const searchEmpty = document.getElementById('search-empty');
const boxes = [...document.querySelectorAll('input[name=liste]')];
const copyButtons = [...document.querySelectorAll('[data-copy]')];
let verification;
let selectedProgramme;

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
  guideWindow.hidden = false;
  searchEmpty.hidden = true;
  search.value = '';
  preview.replaceChildren();
  clearGuideDetail();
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
function clearGuideDetail() {
  selectedProgramme?.setAttribute('aria-pressed', 'false');
  selectedProgramme = null;
  guideDetail.hidden = true;
}

search.addEventListener('input', () => {
  const query = searchText(search.value.trim());
  let visible = false;
  for (const row of preview.children) {
    row.hidden = !row.dataset.name.includes(query);
    if (!row.hidden) visible = true;
  }
  guideWindow.hidden = !visible;
  searchEmpty.hidden = visible;
  clearGuideDetail();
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

const MINUTE = 60000;
const SLOT = 30 * MINUTE;
const WINDOW = 6 * SLOT;
const clock = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const timelineStart = now => Math.floor(now / SLOT) * SLOT;
const guideTime = (start, stop) => clock.format(start) + ' – ' + clock.format(stop);

function xmltvDate(value) {
  const date = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s+([+-]\d{2})(\d{2})$/.exec(value || '');
  if (!date) return NaN;
  const [, yr, month, day, hour, minute, second, offsetHour, offsetMinute] = date;
  return Date.parse(`${yr}-${month}-${day}T${hour}:${minute}:${second}${offsetHour}:${offsetMinute}`);
}

function showProgramme(button, programme, channel, time) {
  clearGuideDetail();
  selectedProgramme = button;
  button.setAttribute('aria-pressed', 'true');
  const label = document.createElement('strong');
  label.textContent = programme.title;
  const byline = document.createTextNode(' · ' + channel + ' · ' + time);
  guideDetail.hidden = false;
  guideDetail.replaceChildren(label, byline);
  if (programme.description) {
    const description = document.createElement('p');
    description.textContent = programme.description;
    guideDetail.append(description);
  }
}

function renderGuide(channels, source, now) {
  const start = timelineStart(now), stop = start + WINDOW;
  const percent = time => (100 * (time - start) / WINDOW) + '%';
  guideBoard.style.setProperty('--now', percent(now));
  const ticks = Array.from({ length: 6 }, (_, index) => {
    const label = document.createElement('span');
    label.textContent = clock.format(start + index * SLOT);
    return label;
  });
  guideTimes.replaceChildren(...ticks);
  guideSource.textContent = source;

  const rows = document.createDocumentFragment();
  for (const [index, channel] of channels.entries()) {
    const row = document.createElement('li');
    row.className = 'guide-row';
    row.dataset.name = searchText(channel.name + ' ' + channel.id);
    const name = document.createElement('span');
    name.className = 'guide-name';
    const number = document.createElement('b');
    number.textContent = String(index + 1).padStart(2, '0');
    name.append(number, channel.name);
    const track = document.createElement('div');
    track.className = 'guide-track';
    const programmes = channel.programmes.filter(event => event.start < stop && event.stop > start);

    for (const event of programmes) {
      const eventStart = Math.max(start, event.start), eventStop = Math.min(stop, event.stop);
      const time = guideTime(event.start, event.stop);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'guide-programme';
      button.style.left = percent(eventStart);
      button.style.width = 'max(1px, calc(' + percent(start + eventStop - eventStart) + ' - 2px))';
      if (event.start <= now && now < event.stop) button.dataset.current = '';
      button.title = channel.name + ' · ' + event.title + ' · ' + time;
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', 'false');
      button.textContent = event.title;
      const schedule = document.createElement('small');
      schedule.textContent = time;
      button.append(schedule);
      button.addEventListener('click', () => showProgramme(button, event, channel.name, time));
      track.append(button);
    }
    if (!programmes.length) {
      const empty = document.createElement('span');
      empty.className = 'guide-unavailable';
      empty.textContent = 'Aucun programme sur cette tranche horaire';
      track.append(empty);
    }
    row.append(name, track);
    rows.append(row);
  }
  preview.replaceChildren(rows);
  monitor.hidden = false;
  guideWindow.scrollTo(0, 0);
  monitor.scrollIntoView({ block: 'start' });
  monitorTitle.focus({ preventScroll: true });
}

function renderChannels(playlist, guide) {
  const doc = new DOMParser().parseFromString(guide, 'application/xml');
  if (!playlist.startsWith('#EXTM3U') || doc.documentElement.localName !== 'tv') throw new Error('Format de liste ou de guide inattendu.');

  const names = new Map([...doc.querySelectorAll('tv > channel')].map(channel => [
    channel.getAttribute('id'), channel.querySelector('display-name')?.textContent,
  ]));
  const programmes = new Map();
  const now = Date.now(), start = timelineStart(now), stop = start + WINDOW;
  for (const programme of doc.querySelectorAll('tv > programme')) {
    const eventStart = xmltvDate(programme.getAttribute('start'));
    const eventStop = xmltvDate(programme.getAttribute('stop'));
    if (!(eventStart < eventStop && eventStart < stop && eventStop > start)) continue;
    const id = programme.getAttribute('channel');
    if (!programmes.has(id)) programmes.set(id, []);
    programmes.get(id).push({
      start: eventStart, stop: eventStop,
      title: programme.querySelector('title')?.textContent || 'Programme sans titre',
      description: programme.querySelector('desc')?.textContent || '',
    });
  }

  const channels = new Map();
  for (const line of playlist.split(/\r?\n/)) {
    if (!line.startsWith('#EXTINF:')) continue;
    const id = /\btvg-id="([^"]+)"/.exec(line)?.[1];
    if (id) channels.set(id, /\btvg-name="([^"]+)"/.exec(line)?.[1] || id);
  }
  if (!channels.size) return message(status, 'Les adresses répondent. Les listes choisies ne contiennent aucune chaîne pour le moment.');
  const entries = [...channels].map(([id, name]) => ({ id, name: names.get(id) || name, programmes: programmes.get(id) || [] }));
  renderGuide(entries, 'Chaînes de ton profil · Horaires locaux', now);
  const count = channels.size === 1 ? '1 chaîne trouvée' : channels.size + ' chaînes trouvées';
  const unmatched = entries.filter(entry => !names.has(entry.id)).length;
  const coverage = unmatched ? unmatched + ' sans guide.' : 'Guide associé.';
  message(status, count + '. ' + coverage, unmatched ? '' : 'success');
}

document.getElementById('show-demo').addEventListener('click', () => {
  verification?.abort();
  verification = null;
  test.disabled = m3u.disabled;
  message(status, '');
  resetMonitor();
  const now = Date.now(), start = timelineStart(now);
  const sample = [
    ['Studio Pixel', [[0, 70, 'Un village à construire'], [70, 135, 'Défis de la communauté'], [135, 180, 'La fin de soirée']]],
    ['Café Gaming', [[0, 50, 'Premières parties'], [50, 105, 'Tournoi du soir'], [105, 180, 'Débrief en direct']]],
    ['La Pause Tech', [[0, 95, 'On monte un PC ensemble'], [95, 180, 'Vos questions en direct']]],
    ['Le Salon Créatif', [[0, 60, 'Hors ligne'], [60, 135, 'Atelier dessin'], [135, 180, 'Les créations du chat']]],
  ];
  const entries = sample.map(([name, events], index) => ({
    id: 'exemple-' + index, name,
    programmes: events.map(([from, to, title]) => ({ start: start + from * MINUTE, stop: start + to * MINUTE, title })),
  }));
  renderGuide(entries, 'Exemple interactif · Chaînes et programmes fictifs', now);
});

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
