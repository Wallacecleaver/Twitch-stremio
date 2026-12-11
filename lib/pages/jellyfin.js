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
const livePreview = document.getElementById('live-preview');
const liveVideo = document.getElementById('live-video');
const liveTitle = document.getElementById('live-preview-title');
const liveStatus = document.getElementById('live-status');
const liveSeek = document.getElementById('live-seek');
const liveDelay = document.getElementById('live-delay');
const liveEdge = document.getElementById('live-edge');
const liveCopy = document.getElementById('live-copy');
let verification;
let selectedProgramme;
let previewChannels = [];
let guideReady = false;
let activeView = 'guide';
let liveRun, livePlayer, liveWindow, liveTrigger, liveHeartbeat, hlsLibrary;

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
  closeLive();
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
      play.addEventListener('click', () => openLive(login, channel.name, play));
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

function closeLive(restoreFocus = false) {
  const trigger = liveTrigger;
  liveRun?.abort();
  liveRun = null;
  liveTrigger = null;
  liveWindow = null;
  clearInterval(liveHeartbeat);
  livePlayer?.destroy();
  livePlayer = null;
  liveVideo.pause();
  if (liveVideo.hasAttribute('src')) {
    liveVideo.removeAttribute('src');
    liveVideo.load();
  }
  livePreview.hidden = true;
  liveCopy.hidden = true;
  liveSeek.disabled = liveEdge.disabled = true;
  liveDelay.textContent = '';
  if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}

function acquireHls() {
  hlsLibrary ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.13/hls.min.js';
    script.integrity = 'sha512-bqtMkEqGSOPPb8qbYSd9gHwR7C5mgmN+Z5Uaquvhana/U9H3zppGvlLV9HOdM7eYHF/GzzhS1lOGzCMhUvYcjQ==';
    script.crossOrigin = 'anonymous';
    script.referrerPolicy = 'no-referrer';
    script.onload = () => resolve(window.Hls);
    script.onerror = () => { script.remove(); reject(new Error('Le lecteur vidéo n’a pas pu être chargé.')); };
    document.head.append(script);
  }).catch(error => { hlsLibrary = null; throw error; });
  return hlsLibrary;
}

function seekWindow() {
  if (liveWindow && liveWindow.end > liveWindow.start) return liveWindow;
  if (!liveVideo.seekable.length) return null;
  return { start: liveVideo.seekable.start(0), end: liveVideo.seekable.end(liveVideo.seekable.length - 1) };
}

function updateLiveSeek() {
  const window = seekWindow();
  if (!liveRun || !window) return;
  const length = Math.max(0, window.end - window.start);
  const offset = Math.max(0, Math.min(length, liveVideo.currentTime - window.start));
  const behind = Math.round(length - offset);
  liveSeek.max = String(length);
  if (document.activeElement !== liveSeek) liveSeek.value = String(offset);
  liveSeek.disabled = liveEdge.disabled = length < 4;
  liveDelay.textContent = behind > 0 ? Math.floor(behind / 60) + ' min ' + (behind % 60) + ' s de retard' : 'Au direct';
  liveSeek.setAttribute('aria-valuetext', liveDelay.textContent);
}

async function openLive(login, name, trigger) {
  const profile = profileId(manifest.value.trim());
  if (!profile) return;
  closeLive();
  const run = new AbortController();
  liveRun = run;
  liveTrigger = trigger;
  const prefix = '/u/' + profile + '/jellyfin/';
  const query = '?chaine=' + encodeURIComponent(login);
  const url = prefix + 'preview.m3u8' + query;
  liveTitle.textContent = name;
  liveVideo.muted = true;
  livePreview.hidden = false;
  message(liveStatus, 'Connexion au direct…');
  livePreview.scrollIntoView({ block: 'nearest' });
  try {
    const nativeHls = !!liveVideo.canPlayType('application/vnd.apple.mpegurl');
    const library = acquireHls().catch(error => { if (!nativeHls) throw error; });
    const [, Hls] = await Promise.all([load(url, run.signal), library]);
    if (liveRun !== run) return;
    if (Hls?.isSupported()) {
      const player = new Hls({ liveDurationInfinity: true, liveSyncDurationCount: 3, backBufferLength: 35 });
      livePlayer = player;
      player.on(Hls.Events.LEVEL_LOADED, (_, { details }) => {
        if (liveRun !== run || !details.fragments.length) return;
        const last = details.fragments.at(-1);
        liveWindow = { start: details.fragments[0].start, end: last.start + last.duration };
        updateLiveSeek();
      });
      player.on(Hls.Events.ERROR, (_, error) => {
        if (liveRun === run && error.fatal) {
          player.destroy();
          livePlayer = null;
          clearInterval(liveHeartbeat);
          message(liveStatus, 'Le direct s’est interrompu. Relance la chaîne pour réessayer.', 'error');
        }
      });
      player.loadSource(url);
      player.attachMedia(liveVideo);
    } else if (nativeHls) liveVideo.src = url;
    else throw new Error('Ce navigateur ne prend pas en charge ce lecteur HLS.');
    liveVideo.play().catch(() => {
      if (liveRun === run) message(liveStatus, 'Appuie sur Lecture pour démarrer.');
    });
    liveCopy.dataset.url = location.origin + prefix + 'dvr.m3u' + query;
    liveCopy.hidden = false;
    liveHeartbeat = setInterval(() => {
      if (liveRun === run && liveVideo.paused) load(url, run.signal).catch(() => {});
    }, 5000);
  } catch (error) {
    if (liveRun === run) message(liveStatus, error.message, 'error');
  }
}

liveVideo.addEventListener('playing', () => {
  if (liveRun) message(liveStatus, 'Le direct est en lecture.', 'success');
});
liveVideo.addEventListener('error', () => {
  if (liveRun && liveVideo.error) {
    clearInterval(liveHeartbeat);
    message(liveStatus, 'Impossible de lire ce direct. Relance la chaîne pour réessayer.', 'error');
  }
});
for (const event of ['timeupdate', 'durationchange', 'progress', 'seeked']) liveVideo.addEventListener(event, updateLiveSeek);
liveSeek.addEventListener('change', () => {
  const window = seekWindow();
  if (window) liveVideo.currentTime = Math.min(window.end - .25, window.start + Number(liveSeek.value));
  liveSeek.blur();
});
liveEdge.addEventListener('click', () => {
  const window = seekWindow();
  if (window) liveVideo.currentTime = livePlayer?.liveSyncPosition ?? Math.max(window.start, window.end - 2);
  liveVideo.play().catch(() => {});
});
liveCopy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(liveCopy.dataset.url);
    message(liveStatus, 'Lien M3U copié. Ajoute-le comme tuner de test dans Jellyfin.', 'success');
  } catch { message(liveStatus, 'Impossible de copier le lien M3U.', 'error'); }
});
document.getElementById('live-close').addEventListener('click', () => closeLive(true));
window.addEventListener('pagehide', () => closeLive());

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

const transferredProfile = new URLSearchParams(location.hash.slice(1)).get('profil');
if (transferredProfile) {
  manifest.value = transferredProfile;
  history.replaceState(null, '', location.pathname + location.search);
}
update();
