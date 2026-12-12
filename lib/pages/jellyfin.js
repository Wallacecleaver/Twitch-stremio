'use strict';

const manifest = document.getElementById('manifest');
const selection = document.getElementById('selection');
const m3u = document.getElementById('m3u');
const xmltv = document.getElementById('xmltv');
const test = document.getElementById('test');
const m3uPreview = document.getElementById('preview-m3u');
const status = document.getElementById('status');
const profileState = document.getElementById('profile-state');
const monitor = document.getElementById('monitor');
const monitorTitle = document.getElementById('monitor-title');
const guideSource = document.getElementById('guide-source');
const guideNotice = document.getElementById('guide-notice');
const guideWindow = document.getElementById('guide-window');
const guideBoard = document.getElementById('guide-board');
const guideTimes = document.getElementById('guide-times');
const guideDetail = document.getElementById('guide-detail');
const preview = document.getElementById('channels');
const channelGrid = document.getElementById('channel-grid');
const channelGroup = document.getElementById('channel-group');
const previewTabs = [...document.querySelectorAll('[data-preview]')];
const search = document.getElementById('search-channels');
const searchEmpty = document.getElementById('search-empty');
const boxes = [...document.querySelectorAll('input[name=liste]')];
const copyButtons = [...document.querySelectorAll('[data-copy]')];
const livePreview = window.TwitchIOPlayer.create(document.getElementById('live-preview'));
const { profileId } = window.TwitchIOPlayer;
let verification;
let selectedProgramme;
let previewChannels = [];
let guideReady = false;
let activeView = 'guide';

function message(element, value, state = '') {
  element.textContent = value;
  element.dataset.state = state;
}

function resetMonitor() {
  livePreview.close();
  monitor.hidden = true;
  guideReady = false;
  previewChannels = [];
  guideWindow.hidden = true;
  channelGrid.replaceChildren();
  message(guideNotice, '');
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
  for (const control of [m3u, xmltv, test, m3uPreview, ...copyButtons]) control.disabled = !ready;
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

function filterPreview() {
  const isList = activeView === 'channels';
  const rows = isList ? channelGrid : preview;
  const group = isList ? channelGroup.value : '';
  const query = searchText(search.value.trim());
  let visible = false;
  for (const row of rows.children) {
    row.hidden = !row.dataset.name.includes(query) || (!!group && group !== row.dataset.group);
    if (!row.hidden) visible = true;
  }
  if (isList) channelGrid.hidden = !visible;
  else guideWindow.hidden = !guideReady || !visible;
  searchEmpty.hidden = visible || (!isList && !guideReady);
  clearGuideDetail();
}

search.addEventListener('input', filterPreview);
channelGroup.addEventListener('change', filterPreview);

function showView(view) {
  activeView = view;
  for (const tab of previewTabs) {
    const chosen = tab.dataset.preview === view;
    tab.setAttribute('aria-pressed', String(chosen));
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !chosen;
  }
  channelGroup.hidden = view !== 'channels' || channelGroup.options.length < 3;
  filterPreview();
}

function revealMonitor(view) {
  showView(view);
  monitor.hidden = false;
  monitor.scrollIntoView({ block: 'start' });
  monitorTitle.focus({ preventScroll: true });
}

function readPlaylist(playlist) {
  if (!playlist.startsWith('#EXTM3U')) throw new Error('Format de liste M3U inattendu.');
  const channels = new Map();
  for (const line of playlist.split(/\r?\n/)) {
    const entry = /^#EXTINF:((?:[^",\r\n]|"[^"]*")*),(.*)$/.exec(line);
    if (!entry) continue;
    const attrs = Object.fromEntries([...entry[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
    const id = attrs['tvg-id'];
    if (!id || channels.has(id)) continue;
    channels.set(id, {
      id,
      name: entry[2].trim() || attrs['tvg-name'] || id,
      number: attrs['tvg-chno'] || String(channels.size + 1),
      logo: attrs['tvg-logo'] || '',
      group: attrs['group-title'] || '',
    });
  }
  return [...channels.values()];
}

function renderTiles(channels) {
  const groups = new Set(channels.map(channel => channel.group).filter(Boolean));
  channelGroup.replaceChildren(new Option('Tous les groupes', ''), ...[...groups].map(group => new Option(group, group)));
  const tiles = document.createDocumentFragment();
  for (const channel of channels) {
    const tile = document.createElement('li');
    tile.className = 'channel-tile';
    tile.dataset.name = searchText(channel.name + ' ' + channel.id + ' ' + channel.number);
    tile.dataset.group = channel.group;
    const art = document.createElement('div');
    art.className = 'channel-art';
    const number = document.createElement('span');
    number.className = 'channel-number';
    number.textContent = channel.number;
    const initials = document.createElement('span');
    initials.className = 'channel-initials';
    initials.setAttribute('aria-hidden', 'true');
    initials.textContent = [...channel.name].slice(0, 2).join('').toLocaleUpperCase('fr');
    art.append(initials, number);
    if (/^https:\/\//i.test(channel.logo)) {
      const logo = document.createElement('img');
      logo.alt = '';
      logo.width = 61;
      logo.height = 61;
      logo.loading = 'lazy';
      logo.decoding = 'async';
      logo.referrerPolicy = 'no-referrer';
      logo.addEventListener('load', () => { logo.dataset.loaded = ''; }, { once: true });
      logo.addEventListener('error', () => logo.remove(), { once: true });
      logo.src = channel.logo;
      art.append(logo);
    }
    const caption = document.createElement('span');
    caption.className = 'channel-caption';
    const name = document.createElement('strong');
    name.textContent = name.title = channel.name;
    caption.append(name);
    if (channel.group) {
      const group = document.createElement('small');
      group.textContent = group.title = channel.group;
      caption.append(group);
    }
    const login = /^twitch\.([a-z0-9_]{3,25})$/.exec(channel.id)?.[1];
    if (login) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'button channel-play';
      play.textContent = 'Regarder';
      play.setAttribute('aria-label', 'Regarder ' + channel.name);
      play.addEventListener('click', () => livePreview.open(profileId(manifest.value.trim()), login, channel.name, play));
      caption.append(play);
    }
    tile.append(art, caption);
    tiles.append(tile);
  }
  channelGrid.replaceChildren(tiles);
  channelGrid.scrollTo(0, 0);
}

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

function renderGuide(channels, now) {
  const start = timelineStart(now), stop = start + WINDOW;
  const percent = time => (100 * (time - start) / WINDOW) + '%';
  guideBoard.style.setProperty('--now', percent(now));
  const ticks = Array.from({ length: 6 }, (_, index) => {
    const label = document.createElement('span');
    label.textContent = clock.format(start + index * SLOT);
    return label;
  });
  guideTimes.replaceChildren(...ticks);

  const rows = document.createDocumentFragment();
  for (const [index, channel] of channels.entries()) {
    const row = document.createElement('li');
    row.className = 'guide-row';
    row.dataset.name = searchText(channel.name + ' ' + channel.id);
    const name = document.createElement('span');
    name.className = 'guide-name';
    const number = document.createElement('b');
    number.textContent = (channel.number || String(index + 1)).padStart(2, '0');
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
  guideWindow.scrollTo(0, 0);
}

function renderXmltv(channels, guide) {
  const doc = new DOMParser().parseFromString(guide, 'application/xml');
  if (doc.documentElement.localName !== 'tv') throw new Error('Format de guide XMLTV inattendu.');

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

  const entries = channels.map(channel => ({ ...channel, name: names.get(channel.id) || channel.name, programmes: programmes.get(channel.id) || [] }));
  renderGuide(entries, now);
  guideReady = true;
  filterPreview();
  const unmatched = entries.filter(entry => !names.has(entry.id)).length;
  const coverage = unmatched ? unmatched + ' sans guide.' : 'Guide associé.';
  message(status, channelCount(channels) + '. ' + coverage, unmatched ? '' : 'success');
}

const channelCount = channels => channels.length === 1 ? '1 chaîne trouvée' : channels.length + ' chaînes trouvées';

document.getElementById('show-demo').addEventListener('click', () => {
  verification?.abort();
  verification = null;
  test.disabled = m3uPreview.disabled = m3u.disabled;
  message(status, '');
  resetMonitor();
  const now = Date.now(), start = timelineStart(now);
  const sample = [
    ['Studio Pixel', 'Mes chaînes suivies', [[0, 70, 'Un village à construire'], [70, 135, 'Défis de la communauté'], [135, 180, 'La fin de soirée']]],
    ['Café Gaming', 'Mes chaînes suivies', [[0, 50, 'Premières parties'], [50, 105, 'Tournoi du soir'], [105, 180, 'Débrief en direct']]],
    ['La Pause Tech', 'Lives en français', [[0, 95, 'On monte un PC ensemble'], [95, 180, 'Vos questions en direct']]],
    ['Le Salon Créatif', 'Lives en français', [[0, 60, 'Hors ligne'], [60, 135, 'Atelier dessin'], [135, 180, 'Les créations du chat']]],
  ];
  previewChannels = sample.map(([name, group, events], index) => ({
    id: 'exemple-' + index, name, group, number: String(index + 1), logo: '',
    programmes: events.map(([from, to, title]) => ({ start: start + from * MINUTE, stop: start + to * MINUTE, title })),
  }));
  guideReady = true;
  guideSource.textContent = 'Exemple interactif · Chaînes et programmes fictifs';
  renderTiles(previewChannels);
  renderGuide(previewChannels, now);
  revealMonitor('guide');
});

async function verify(view, reuse = false) {
  if (verification) return;
  const controller = verification = new AbortController();
  test.disabled = m3uPreview.disabled = true;
  if (!reuse) resetMonitor();
  message(status, 'Vérification en cours…');
  try {
    if (!reuse) {
      const playlist = await load(m3u.value, controller.signal);
      if (controller.signal.aborted) return;
      previewChannels = readPlaylist(playlist);
      if (!previewChannels.length) return message(status, 'La playlist répond. Les listes choisies ne contiennent aucune chaîne pour le moment.');
      guideSource.textContent = 'Chaînes de ton profil';
      renderTiles(previewChannels);
      revealMonitor(view);
    }
    if (view === 'channels') return message(status, channelCount(previewChannels) + ' dans la playlist M3U.', 'success');

    message(guideNotice, 'Chargement du guide XMLTV…');
    const guide = await load(xmltv.value, controller.signal);
    if (controller.signal.aborted) return;
    renderXmltv(previewChannels, guide);
    message(guideNotice, '');
  } catch (error) {
    if (controller.signal.aborted) return;
    if (previewChannels.length) message(guideNotice, 'Guide XMLTV indisponible. ' + error.message, 'error');
    message(status, 'Vérification impossible. ' + error.message, 'error');
  } finally {
    if (verification === controller) {
      verification = null;
      test.disabled = m3uPreview.disabled = false;
    }
  }
}

test.addEventListener('click', () => verify('guide'));
m3uPreview.addEventListener('click', () => verify('channels'));
previewTabs.forEach(tab => tab.addEventListener('click', () => {
  const view = tab.dataset.preview;
  showView(view);
  if (view === 'guide' && !guideReady) verify(view, true);
}));

// TwitchIO comme serveur : mot de passe d'application et Quick Connect.
const srv = name => document.getElementById('srv-' + name);
const srvStatus = srv('status');
srv('url').value = location.origin;
let srvTicket = 0;

async function srvCall(action, extra) {
  const id = profileId(srv('profile').value.trim());
  if (!id) throw new Error('Colle d’abord le lien de ton profil (…/u/…/manifest.json).');
  const response = await fetch('/jellyfin/twitchio/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: id, ...extra }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Erreur HTTP ' + response.status + '.');
  return data;
}

async function srvPassword(reset) {
  const ticket = ++srvTicket;
  try {
    const { password } = await srvCall('password', { reset });
    if (ticket !== srvTicket) return;
    srv('pass').value = password;
    srv('reset').hidden = false;
    message(srvStatus, reset ? 'Nouveau mot de passe : reconnecte tes appareils.' : 'Mot de passe prêt. Garde-le privé.', 'success');
  } catch (error) { if (ticket === srvTicket) message(srvStatus, error.message, 'error'); }
}

srv('get').addEventListener('click', () => srvPassword(false));
srv('reset').addEventListener('click', () => srvPassword(true));
srv('profile').addEventListener('input', () => { srvTicket++; srv('pass').value = ''; srv('reset').hidden = true; message(srvStatus, ''); });
srv('show').addEventListener('click', () => {
  const hidden = srv('pass').type === 'password';
  srv('pass').type = hidden ? 'text' : 'password';
  srv('show').textContent = hidden ? 'Masquer' : 'Voir';
  srv('show').setAttribute('aria-pressed', String(hidden));
});
srv('connect').addEventListener('click', async () => {
  try {
    await srvCall('quickconnect', { code: srv('code').value });
    srv('code').value = '';
    message(srvStatus, 'Appareil connecté : retourne dans ton application.', 'success');
  } catch (error) { message(srvStatus, error.message, 'error'); }
});
document.querySelectorAll('[data-server-copy]').forEach(button => button.addEventListener('click', async () => {
  const value = document.getElementById(button.dataset.serverCopy).value;
  if (!value) return message(srvStatus, 'Rien à copier pour le moment.', 'error');
  try { await navigator.clipboard.writeText(value); message(srvStatus, 'Copié.', 'success'); }
  catch { message(srvStatus, 'Impossible de copier automatiquement.', 'error'); }
}));

// Les liens « #installation » et « #configuration » ouvrent la partie M3U repliée.
const m3uSection = document.getElementById('m3u-section');
const openM3u = () => { if (['#installation', '#configuration'].includes(location.hash)) m3uSection.open = true; };
addEventListener('hashchange', openM3u);
openM3u();

// Vitrine : les lives français du moment (la page reste complète s'ils ne chargent pas).
fetch('/jellyfin/vitrine').then(response => response.json()).then(lives => {
  const wall = document.getElementById('wall');
  for (const live of lives) {
    const tile = document.createElement('a');
    tile.className = 'tile';
    tile.href = 'https://www.twitch.tv/' + live.login;
    tile.target = '_blank';
    tile.rel = 'noreferrer';
    const image = document.createElement('img');
    image.alt = '';
    image.src = 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + live.login + '-640x360.jpg';
    const badge = document.createElement('b');
    badge.textContent = 'EN DIRECT  ' + live.viewers;
    const caption = document.createElement('span');
    caption.textContent = live.name + (live.game ? ', ' + live.game : '');
    tile.append(image, badge, caption);
    wall.append(tile);
  }
  wall.hidden = !lives.length;
}).catch(() => {});

const transferredProfile = new URLSearchParams(location.hash.slice(1)).get('profil');
if (transferredProfile) {
  manifest.value = transferredProfile;
  document.getElementById('srv-profile').value = transferredProfile;
  history.replaceState(null, '', location.pathname + location.search);
}
update();
