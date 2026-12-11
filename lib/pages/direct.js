'use strict';

const form = document.getElementById('direct-form');
const profileField = document.getElementById('direct-profile');
const channelField = document.getElementById('direct-channel');
const status = document.getElementById('direct-status');
const player = window.TwitchIOPlayer.create(document.getElementById('live-preview'));
const { profileId } = window.TwitchIOPlayer;
const loginPattern = /^[a-z0-9_]{3,25}$/;

function channelLogin(input) {
  const value = input.trim().toLowerCase().replace(/^@/, '');
  if (loginPattern.test(value)) return value;
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value);
    if (!['http:', 'https:'].includes(url.protocol) || !/^(?:www\.|m\.)?twitch\.tv$/.test(url.hostname)) return '';
    return /^\/([a-z0-9_]{3,25})\/?$/.exec(url.pathname)?.[1] || '';
  } catch { return ''; }
}

const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.has('profil')) {
  profileField.value = profileId(fragment.get('profil'));
  history.replaceState(null, '', location.pathname + location.search);
} else {
  try { profileField.value = profileId(JSON.parse(localStorage.getItem('twprofile'))?.id || ''); }
  catch { /* aucun profil enregistré dans ce navigateur */ }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const profile = profileId(profileField.value.trim());
  const login = channelLogin(channelField.value);
  if (!profile || !login) {
    status.dataset.state = 'error';
    status.textContent = profile ? 'Saisis le pseudo de la chaîne ou son lien Twitch.' : 'Colle le lien d’un profil TwitchIO enregistré, de la forme …/u/…/manifest.json.';
    (profile ? channelField : profileField).focus();
    return;
  }
  status.textContent = '';
  player.open(profile, login, login, event.submitter || form.querySelector('button'));
});
