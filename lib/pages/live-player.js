'use strict';

(() => {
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

  async function load(url, signal) {
    const response = await fetch(url, { signal });
    const body = await response.text();
    if (!response.ok) {
      const detail = response.headers.get('content-type')?.startsWith('text/plain') ? body.trim() : '';
      throw new Error(detail.slice(0, 180) || 'Erreur HTTP ' + response.status + '.');
    }
    return body;
  }

  let hlsLibrary;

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

  function create(root) {
    const livePreview = root;
    const liveVideo = root.querySelector('#live-video');
    const liveTitle = root.querySelector('#live-preview-title');
    const liveStatus = root.querySelector('#live-status');
    const liveSeek = root.querySelector('#live-seek');
    const liveDelay = root.querySelector('#live-delay');
    const liveEdge = root.querySelector('#live-edge');
    const liveCopy = root.querySelector('#live-copy');
    let liveRun, livePlayer, liveWindow, liveTrigger, liveHeartbeat;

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
      if (liveCopy) liveCopy.hidden = true;
      liveSeek.disabled = liveEdge.disabled = true;
      liveDelay.textContent = '';
      if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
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

    async function openLive(profile, login, name, trigger) {
      closeLive();
      const run = new AbortController();
      liveRun = run;
      liveTrigger = trigger;
      const prefix = '/u/' + profile;
      const url = prefix + '/dvr/' + login + '.m3u8';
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
        if (liveCopy) {
          liveCopy.dataset.url = location.origin + prefix + '/jellyfin/dvr.m3u?chaine=' + encodeURIComponent(login);
          liveCopy.hidden = false;
        }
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
    liveCopy?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(liveCopy.dataset.url);
        message(liveStatus, 'Lien M3U copié. Ajoute-le comme tuner de test dans Jellyfin.', 'success');
      } catch { message(liveStatus, 'Impossible de copier le lien M3U.', 'error'); }
    });
    root.querySelector('#live-close').addEventListener('click', () => closeLive(true));
    window.addEventListener('pagehide', () => closeLive());

    return { open: openLive, close: closeLive };
  }

  window.TwitchIOPlayer = { create, profileId };
})();
