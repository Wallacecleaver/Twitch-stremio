'use strict';
// Serveur « façon Jellyfin » : TwitchIO s'ajoute comme un serveur dans Infuse, Streamyfin, Rafale, Vesper…
// Seule la partie de l'API Jellyfin utile à ces applications est reproduite : connexion (mot de passe ou
// Quick Connect), bibliothèques, fiches, images et lecture (HLS servi par les routes /u/<id>/p/ existantes).
const crypto = require('crypto');

const VERSION = '10.10.7';
const hash = (s, n = 32) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n);
const SERVER_ID = hash('twitchio-server');
const LIBS = { suivies: 'Mes chaînes suivies', fr: 'Lives en français', top: 'Top Twitch' };
const libId = key => hash('lib:' + key);
const userId = profile => hash('user:' + profile);
// Premiers segments reconnus quand l'application utilise la racine du site comme adresse de serveur.
const ROOTS = new Set(['system', 'users', 'userviews', 'useritems', 'items', 'quickconnect', 'branding', 'videos', 'sessions', 'shows',
  'displaypreferences', 'library', 'playingitems', 'userplayeditems', 'userfavoriteitems', 'livetv', 'genres', 'persons', 'mediasegments', 'movies', 'artists']);
const PASSWORD_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // sans i, l, o, 0, 1 : facile à recopier
const QC_TTL = 10 * 60e3, MAX_QC = 200, MAX_SESSIONS = 10, MAX_IDS = 4000;

function createJellyfinApi({ store, loadProfile, library, channelInfo, readBody, originOf, idRe }) {
  const quick = new Map();    // secret -> { code, profile, exp, client }
  const attempts = new Map(); // adresse IP -> { n, exp }
  let ids = null;             // identifiant Jellyfin -> pseudo Twitch

  const reply = (res, status, body, headers = {}) => {
    const data = body === null ? '' : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...headers });
    res.end(res.req?.method === 'HEAD' ? undefined : data);
    return true;
  };
  const redirect = (res, url) => reply(res, 302, null, { Location: url });
  const empty = res => reply(res, 200, { Items: [], TotalRecordCount: 0, StartIndex: 0 });

  function limited(req, failed) {
    const ip = store.ipOf(req), now = Date.now();
    let a = attempts.get(ip);
    if (!a || a.exp < now) a = { n: 0, exp: now + 10 * 60e3 };
    if (failed) { a.n++; attempts.set(ip, a); if (attempts.size > 1000) attempts.delete(attempts.keys().next().value); }
    return a.n >= 15;
  }

  async function body(req) {
    const raw = await readBody(req);
    let data = {};
    try { data = JSON.parse(raw); } catch { data = Object.fromEntries(new URLSearchParams(raw)); }
    // noms de champs sans casse (Username / username, Pw / pw)
    return Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k.toLowerCase(), v]));
  }

  /* ---------- mot de passe d'application et sessions ---------- */
  const sessionsOf = async profile => { try { return JSON.parse(await store.getKey('jfs:' + profile)) || []; } catch { return []; } };
  async function password(profile, reset) {
    let pw = await store.getKey('jfp:' + profile);
    if (pw && !reset) return pw;
    if (pw) { // nouveau mot de passe : les appareils déjà connectés sont déconnectés
      await store.delKey('jfw:' + hash(pw));
      for (const t of await sessionsOf(profile)) await store.delKey('jft:' + t);
      await store.delKey('jfs:' + profile);
    }
    pw = Array.from({ length: 12 }, () => PASSWORD_CHARS[crypto.randomInt(PASSWORD_CHARS.length)]).join('');
    await store.setKey('jfp:' + profile, pw);
    await store.setKey('jfw:' + hash(pw), profile);
    return pw;
  }

  async function openSession(profile, name, req) {
    const token = crypto.randomBytes(16).toString('hex'), list = await sessionsOf(profile);
    list.push(hash(token));
    while (list.length > MAX_SESSIONS) await store.delKey('jft:' + list.shift());
    await store.setKey('jft:' + hash(token), profile);
    await store.setKey('jfs:' + profile, JSON.stringify(list));
    const user = userDto(profile, name);
    return { User: user, AccessToken: token, ServerId: SERVER_ID, SessionInfo: sessionInfo(profile, user.Name, req) };
  }

  function tokenOf(req, url) {
    const auth = String(req.headers['x-emby-authorization'] || req.headers.authorization || '');
    const m = /Token="?([a-f0-9]{32})/i.exec(auth);
    return m?.[1] || req.headers['x-emby-token'] || req.headers['x-mediabrowser-token']
      || url.searchParams.get('api_key') || url.searchParams.get('ApiKey') || url.searchParams.get('apikey') || '';
  }

  /* ---------- objets Jellyfin ---------- */
  const userDto = (profile, name) => ({
    Name: String(name || 'TwitchIO').slice(0, 40), ServerId: SERVER_ID, Id: userId(profile),
    HasPassword: true, HasConfiguredPassword: true, HasConfiguredEasyPassword: false, EnableAutoLogin: false,
    LastLoginDate: new Date().toISOString(), LastActivityDate: new Date().toISOString(),
    Configuration: {
      PlayDefaultAudioTrack: true, SubtitleLanguagePreference: '', DisplayMissingEpisodes: false, GroupedFolders: [], SubtitleMode: 'Default',
      DisplayCollectionsView: false, EnableLocalPassword: false, OrderedViews: [], LatestItemsExcludes: [], MyMediaExcludes: [],
      HidePlayedInLatest: false, RememberAudioSelections: true, RememberSubtitleSelections: true, EnableNextEpisodeAutoPlay: false,
    },
    Policy: {
      IsAdministrator: false, IsHidden: false, IsDisabled: false, BlockedTags: [], EnableUserPreferenceAccess: true, AccessSchedules: [],
      BlockUnratedItems: [], EnableRemoteControlOfOtherUsers: false, EnableSharedDeviceControl: false, EnableRemoteAccess: true,
      EnableLiveTvManagement: false, EnableLiveTvAccess: false, EnableMediaPlayback: true, EnableAudioPlaybackTranscoding: false,
      EnableVideoPlaybackTranscoding: false, EnablePlaybackRemuxing: true, EnableContentDeletion: false, EnableContentDeletionFromFolders: [],
      EnableContentDownloading: false, EnableSyncTranscoding: false, EnableMediaConversion: false, EnabledDevices: [], EnableAllDevices: true,
      EnabledChannels: [], EnableAllChannels: true, EnabledFolders: [], EnableAllFolders: true, InvalidLoginAttemptCount: 0,
      EnablePublicSharing: false, RemoteClientBitrateLimit: 0, SyncPlayAccess: 'None',
      AuthenticationProviderId: 'Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider',
      PasswordResetProviderId: 'Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider',
    },
  });
  const sessionInfo = (profile, name, req) => ({
    Id: hash('session:' + profile), UserId: userId(profile), UserName: name, ServerId: SERVER_ID,
    Client: 'TwitchIO', DeviceId: 'twitchio', DeviceName: 'TwitchIO', ApplicationVersion: VERSION,
    RemoteEndPoint: store.ipOf(req), LastActivityDate: new Date().toISOString(), IsActive: true,
    PlayableMediaTypes: ['Video'], SupportedCommands: [], SupportsRemoteControl: false, SupportsMediaControl: false,
  });
  const publicInfo = (req, name) => ({
    LocalAddress: originOf(req), ServerName: name, Version: VERSION, ProductName: 'Jellyfin Server',
    OperatingSystem: 'Linux', Id: SERVER_ID, StartupWizardCompleted: true,
  });
  const viewDto = key => ({
    Name: LIBS[key], Id: libId(key), ServerId: SERVER_ID, Type: 'CollectionFolder', CollectionType: 'movies', IsFolder: true,
    ImageTags: { Primary: 'lib' }, BackdropImageTags: [], PrimaryImageAspectRatio: 1.7777, UserData: userData(libId(key)),
  });
  const userData = id => ({ PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false, Key: id, ItemId: id });

  async function loadIds() {
    if (!ids) { try { ids = new Map(Object.entries(JSON.parse(await store.getKey('jfids')) || {})); } catch { ids = new Map(); } }
    return ids;
  }
  async function remember(logins) {
    await loadIds();
    let changed = false;
    for (const login of logins) {
      const id = hash('ch:' + login);
      if (!ids.has(id)) { ids.set(id, login); changed = true; }
    }
    while (ids.size > MAX_IDS) ids.delete(ids.keys().next().value);
    if (changed) await store.setKey('jfids', JSON.stringify(Object.fromEntries(ids)));
  }

  function itemDto({ login, info }, req, parent) {
    const id = hash('ch:' + login), tag = String(Math.floor(Date.now() / 300000)); // nouvelle vignette toutes les 5 min
    return {
      Name: info.name || login, SortName: info.name || login, Id: id, ServerId: SERVER_ID, Type: 'Movie', MediaType: 'Video',
      IsFolder: false, ParentId: parent ? libId(parent) : undefined, LocationType: 'Remote', VideoType: 'VideoFile', Container: 'hls',
      Overview: [info.title, info.game && 'Jeu : ' + info.game, info.viewers ? info.viewers.toLocaleString('fr-FR') + ' spectateurs' : ''].filter(Boolean).join('\n'),
      Taglines: info.title ? [info.title] : [], Genres: info.game ? [info.game] : [], GenreItems: [], Tags: [], Studios: [], People: [],
      ProductionYear: new Date().getFullYear(), PremiereDate: new Date().toISOString(), DateCreated: new Date().toISOString(),
      ImageTags: { Primary: tag, Thumb: tag }, BackdropImageTags: [tag], PrimaryImageAspectRatio: 1.7777,
      UserData: userData(id), CanDownload: false, ProviderIds: {}, MediaSources: [mediaSource(login, info.name, req, '')], MediaStreams: streams(),
    };
  }
  const streams = () => [
    { Type: 'Video', Index: 0, Codec: 'h264', IsDefault: true, IsExternal: false, IsInterlaced: false, IsForced: false },
    { Type: 'Audio', Index: 1, Codec: 'aac', IsDefault: true, IsExternal: false, IsInterlaced: false, IsForced: false, Channels: 2 },
  ];
  const mediaSource = (login, name, req, profile) => ({
    Id: hash('ch:' + login), Name: 'Direct · qualité automatique', Type: 'Default', Protocol: 'Http', Container: 'hls',
    // l'adresse complète (qui contient l'identifiant du profil) n'est donnée qu'à la lecture
    Path: profile ? originOf(req) + '/u/' + profile + '/p/' + login + '.m3u8' : undefined,
    IsRemote: true, IsInfiniteStream: true, RequiresOpening: false, RequiresClosing: false, RequiresLooping: false,
    SupportsDirectPlay: true, SupportsDirectStream: true, SupportsTranscoding: false, SupportsProbing: false,
    ReadAtNativeFramerate: false, MediaStreams: streams(), MediaAttachments: [], Formats: [], RequiredHttpHeaders: {},
    DefaultAudioStreamIndex: 1,
  });

  async function channels(profile, key) {
    const list = await library(profile, key);
    await remember(list.map(c => c.login));
    return list;
  }
  async function findChannel(id) {
    const login = (await loadIds()).get(id);
    if (!login) return null;
    const info = await channelInfo(login);
    return { login, info: info || { name: login } };
  }

  function page(res, items, url) {
    const q = name => [...url.searchParams].find(([k]) => k.toLowerCase() === name)?.[1];
    const start = Math.max(0, parseInt(q('startindex'), 10) || 0), limit = parseInt(q('limit'), 10);
    return reply(res, 200, { Items: items.slice(start, limit > 0 ? start + limit : undefined), TotalRecordCount: items.length, StartIndex: start });
  }

  async function items(req, res, url, profile) {
    const params = Object.fromEntries([...url.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
    const clean = s => String(s || '').replace(/-/g, '').toLowerCase();
    if (params.ids) {
      const found = [];
      for (const id of params.ids.split(',').slice(0, 30)) { const c = await findChannel(clean(id)); if (c) found.push(itemDto(c, req)); }
      return page(res, found, url);
    }
    const types = (params.includeitemtypes || '').toLowerCase();
    if (types && !/movie|video|collectionfolder/.test(types)) return empty(res);
    const filters = (params.filters || '').toLowerCase();
    if (/isfavorite|isplayed|isresumable/.test(filters) || params.isfavorite === 'true' || params.isplayed === 'true') return empty(res);
    const key = Object.keys(LIBS).find(k => libId(k) === clean(params.parentid));
    if (params.parentid && !key) return empty(res);
    const search = String(params.searchterm || '').trim().toLowerCase().replace(/^@/, '');
    if (!key && !search && params.recursive !== 'true' && !types) return page(res, (await views(profile)), url);
    const merged = new Map();
    for (const k of key ? [key] : Object.keys(LIBS)) {
      for (const c of await channels(profile, k).catch(() => [])) if (!merged.has(c.login)) merged.set(c.login, itemDto(c, req, k));
    }
    let list = [...merged.values()];
    if (search) {
      list = list.filter(i => i.Name.toLowerCase().includes(search));
      // pseudo exact : la chaîne est proposée même si elle n'est dans aucune liste
      if (/^[a-z0-9_]{3,25}$/.test(search) && !merged.has(search)) {
        const info = await channelInfo(search);
        if (info?.live) { await remember([search]); list.unshift(itemDto({ login: search, info }, req)); }
      }
    }
    return page(res, list, url);
  }

  async function views(profile) {
    const out = [];
    for (const key of Object.keys(LIBS)) if (await library.enabled(profile, key)) out.push(viewDto(key));
    return out;
  }

  /* ---------- routes du site web : mot de passe et validation Quick Connect ---------- */
  async function web(req, res, action) {
    if (req.method !== 'POST') return reply(res, 405, { error: 'Méthode non autorisée' });
    if (limited(req)) return reply(res, 429, { error: 'Trop d’essais : réessaie dans quelques minutes.' });
    const b = await body(req);
    const profile = String(b.profile || '');
    if (!idRe.test(profile) || !(await loadProfile(profile))) { limited(req, true); return reply(res, 404, { error: 'Profil introuvable.' }); }
    if (action === 'password') return reply(res, 200, { password: await password(profile, b.reset === true) });
    const code = String(b.code || '').replace(/\D/g, '');
    const entry = [...quick.values()].find(q => q.code === code && q.exp > Date.now() && !q.profile);
    if (!entry) { limited(req, true); return reply(res, 404, { error: 'Code inconnu ou expiré.' }); }
    entry.profile = profile;
    return reply(res, 200, { ok: true });
  }

  const quickDto = (secret, q) => ({
    Authenticated: !!q.profile, Secret: secret, Code: q.code, ...q.client, DateAdded: new Date(q.exp - QC_TTL).toISOString(),
  });

  /* ---------- API ---------- */
  return async function handle(req, res, seg, url, { name, maint }) {
    let parts = seg.map(s => s.toLowerCase()), raw = seg;
    const prefixed = parts[0] === 'jellyfin' || parts[0] === 'emby';
    if (prefixed) { parts = parts.slice(1); raw = raw.slice(1); }
    if (parts[0] === 'emby') { parts = parts.slice(1); raw = raw.slice(1); }
    if (prefixed && parts[0] === 'twitchio' && ['password', 'quickconnect'].includes(parts[1])) return web(req, res, parts[1]);
    if (!ROOTS.has(parts[0])) return false;
    const path = parts.join('/');

    if (path === 'system/info/public') return reply(res, 200, publicInfo(req, name));
    if (path === 'system/ping') return reply(res, 200, 'Jellyfin Server');
    if (path === 'branding/configuration') return reply(res, 200, { LoginDisclaimer: '', CustomCss: '', SplashscreenEnabled: false });
    if (path === 'branding/css' || path === 'branding/css.css') return reply(res, 204, null);
    if (path === 'users/public') return reply(res, 200, []);
    if (path === 'quickconnect/enabled') return reply(res, 200, true);
    if (path === 'quickconnect/initiate') {
      for (const [s, q] of quick) if (q.exp < Date.now()) quick.delete(s);
      if (quick.size >= MAX_QC) return reply(res, 429, { error: 'Trop de demandes' });
      const auth = String(req.headers['x-emby-authorization'] || req.headers.authorization || '');
      const field = k => (new RegExp(k + '="([^"]{0,80})"', 'i').exec(auth)?.[1] || 'Application');
      const secret = crypto.randomBytes(32).toString('hex');
      const q = { code: String(crypto.randomInt(100000, 1000000)), profile: '', exp: Date.now() + QC_TTL,
        client: { DeviceId: field('DeviceId'), DeviceName: field('Device'), AppName: field('Client'), AppVersion: field('Version') } };
      quick.set(secret, q);
      return reply(res, 200, quickDto(secret, q));
    }
    if (path === 'quickconnect/connect') {
      const secret = url.searchParams.get('secret') || url.searchParams.get('Secret') || '';
      const q = quick.get(secret);
      return q && q.exp > Date.now() ? reply(res, 200, quickDto(secret, q)) : reply(res, 404, { error: 'Demande expirée' });
    }
    if (path === 'users/authenticatebyname') {
      if (limited(req)) return reply(res, 429, { error: 'Trop d’essais' });
      const b = await body(req);
      const pw = String(b.pw || b.password || '').trim().toLowerCase();
      const profile = pw && await store.getKey('jfw:' + hash(pw));
      if (!profile || !(await loadProfile(profile))) { limited(req, true); return reply(res, 401, { error: 'Mot de passe incorrect' }); }
      return reply(res, 200, await openSession(profile, b.username, req));
    }
    if (path === 'users/authenticatewithquickconnect') {
      const b = await body(req), secret = String(b.secret || ''), q = quick.get(secret);
      if (!q || !q.profile || q.exp < Date.now()) return reply(res, 401, { error: 'Code non validé' });
      quick.delete(secret);
      const p = await loadProfile(q.profile);
      return reply(res, 200, await openSession(q.profile, p?.pseudo, req));
    }
    // images : les applications les chargent sans jeton (comme avec un vrai serveur Jellyfin)
    if (parts[0] === 'items' && parts[2] === 'images') {
      const login = (await loadIds()).get(parts[1]?.replace(/-/g, ''));
      if (!login) return redirect(res, originOf(req) + '/logo.png');
      const info = await channelInfo(login);
      const live = 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-640x360.jpg?t=' + Math.floor(Date.now() / 300000);
      return redirect(res, info && !info.live ? (info.banner || info.avatar || live) : live);
    }
    // lecture : certains lecteurs n'envoient pas le jeton sur l'adresse de la vidéo, l'identifiant de session de lecture le remplace
    const video = parts[0] === 'videos' || (parts[0] === 'items' && parts[2] === 'download');

    const token = tokenOf(req, url) || (video ? url.searchParams.get('PlaySessionId') || url.searchParams.get('playSessionId') || '' : '');
    const profile = /^[a-f0-9]{32}$/i.test(token) && await store.getKey('jft:' + hash(token));
    const saved = profile && await loadProfile(profile);
    if (!saved) return reply(res, 401, { error: 'Connexion requise' });
    if (maint) return reply(res, 503, { error: 'Addon en maintenance' });

    if (video) {
      const c = await findChannel((parts[1] || '').replace(/-/g, ''));
      return c ? redirect(res, originOf(req) + '/u/' + profile + '/p/' + c.login + '.m3u8') : reply(res, 404, { error: 'Chaîne inconnue' });
    }

    // /Users/{id}/… : anciennes adresses, ramenées aux nouvelles
    let p = parts;
    if (p[0] === 'users' && p.length > 1 && p[1] !== 'me') p = p.slice(2);
    const route = p.join('/');
    if (route === '' || route === 'users/me') return reply(res, 200, userDto(profile, saved.pseudo));
    if (route === 'users') return reply(res, 200, [userDto(profile, saved.pseudo)]);
    if (route === 'system/info') return reply(res, 200, { ...publicInfo(req, name), HasPendingRestart: false, CanSelfRestart: false, SupportsLibraryMonitor: false });
    if (route === 'system/endpoint') return reply(res, 200, { IsLocal: false, IsInNetwork: false });
    if (route === 'userviews' || route === 'views' || route === 'library/mediafolders') {
      const list = await views(profile);
      return reply(res, 200, { Items: list, TotalRecordCount: list.length, StartIndex: 0 });
    }
    if (route === 'userviews/groupingoptions' || route === 'groupingoptions') return reply(res, 200, []);
    if (route === 'items/latest') {
      const parent = (url.searchParams.get('parentId') || url.searchParams.get('ParentId') || '').replace(/-/g, '').toLowerCase();
      const key = Object.keys(LIBS).find(k => libId(k) === parent);
      const list = key ? await channels(profile, key).catch(() => []) : [];
      const limit = parseInt(url.searchParams.get('limit') || url.searchParams.get('Limit'), 10) || 20;
      return reply(res, 200, list.slice(0, limit).map(c => itemDto(c, req, key)));
    }
    if (route === 'items/resume' || route === 'useritems/resume' || route === 'items/suggestions' || route === 'shows/nextup') return empty(res);
    if (route === 'items') return items(req, res, url, profile);
    if (p[0] === 'items' && p.length === 2) {
      const id = p[1].replace(/-/g, '');
      const key = Object.keys(LIBS).find(k => libId(k) === id);
      if (key) return reply(res, 200, viewDto(key));
      const c = await findChannel(id);
      return c ? reply(res, 200, itemDto(c, req)) : reply(res, 404, { error: 'Introuvable' });
    }
    if (p[0] === 'items' && p[2] === 'playbackinfo') {
      const c = await findChannel(p[1].replace(/-/g, ''));
      if (!c) return reply(res, 404, { error: 'Chaîne inconnue' });
      return reply(res, 200, { MediaSources: [mediaSource(c.login, c.info.name, req, profile)], PlaySessionId: token });
    }
    if (p[0] === 'items' && (p[2] === 'intros' || p[2] === 'similar')) return empty(res);
    if (p[0] === 'items' && (p[2] === 'localtrailers' || p[2] === 'specialfeatures')) return reply(res, 200, []);
    if (p[0] === 'displaypreferences') return reply(res, 200, { Id: p[1] || 'usersettings', CustomPrefs: {}, SortBy: 'SortName', SortOrder: 'Ascending', Client: url.searchParams.get('client') || 'emby' });
    if (p[0] === 'sessions' || p[0] === 'playingitems') return route === 'sessions' ? reply(res, 200, []) : reply(res, 204, null);
    if (p[0] === 'userplayeditems' || p[0] === 'userfavoriteitems' || p[0] === 'playeditems' || p[0] === 'favoriteitems') return reply(res, 200, userData(p[1] || ''));
    if (p[0] === 'mediasegments' || p[0] === 'genres' || p[0] === 'persons' || p[0] === 'artists' || p[0] === 'livetv' || p[0] === 'movies') return empty(res);
    return reply(res, 404, { error: 'Non pris en charge' });
  };
}

module.exports = { createJellyfinApi, ROOTS };
