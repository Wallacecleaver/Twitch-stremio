'use strict';
// Chaînes Twitch qui diffusent ou co-streament les matchs Valorant.
// L'ordre = ordre d'affichage quand plusieurs sont en direct (la langue préférée passe avant).
// `role` : 'Officiel' ou 'Co-stream'. Modifiable depuis le dashboard (Réglages › Chaînes), qui remplace cette liste.
const VAL = [
  { login: 'valorant', label: 'VALORANT', lang: 'EN', role: 'Officiel' },
  { login: 'valorant_emea', label: 'VALORANT EMEA', lang: 'EN', role: 'Officiel' },
  { login: 'valorant_fr', label: 'VALORANT FR', lang: 'FR', role: 'Officiel' },
  { login: 'kamet0', label: 'Kameto', lang: 'FR', role: 'Co-stream' },
  { login: 'gotaga', label: 'Gotaga', lang: 'FR', role: 'Co-stream' },
  { login: 'itachi', label: 'itachi', lang: 'FR', role: 'Co-stream' },
  { login: 'tarik', label: 'tarik', lang: 'EN', role: 'Co-stream' },
];
VAL.forEach(c => { c.game = 'val'; });

// League of Legends (LEC, Worlds, MSI). Co-streamers français et anglophones habituels.
const LOL = [
  { login: 'lec', label: 'LEC', lang: 'EN', role: 'Officiel' },
  { login: 'riotgames', label: 'Riot Games', lang: 'EN', role: 'Officiel' },
  { login: 'otplol_', label: 'OTP', lang: 'FR', role: 'Officiel' },
  { login: 'kamet0', label: 'Kameto', lang: 'FR', role: 'Co-stream' },
  { login: 'skyyart', label: 'Skyyart', lang: 'FR', role: 'Co-stream' },
  { login: 'traytonlol', label: 'Trayton', lang: 'FR', role: 'Co-stream' },
  { login: 'zaboutine', label: 'Zaboutine', lang: 'FR', role: 'Co-stream' },
  { login: 'caedrel', label: 'Caedrel', lang: 'EN', role: 'Co-stream' },
  { login: 'imls', label: 'LS', lang: 'EN', role: 'Co-stream' },
  { login: 'jankos', label: 'Jankos', lang: 'EN', role: 'Co-stream' },
  { login: 'doublelift', label: 'Doublelift', lang: 'EN', role: 'Co-stream' },
];
LOL.forEach(c => { c.game = 'lol'; });
// Fortnite (FNCS, championnat du monde, EWC) : la chaîne officielle ; les co-streamers se trouvent par le titre ou s'ajoutent dans le dashboard.
const FN = [{ login: 'fortnite', label: 'Fortnite', lang: 'EN', role: 'Officiel', game: 'fn' }];
// Rocket League : chaînes officielles et co-streamers annoncés pour le Club Kick-Off de Londres (saison 2027, décembre 2026).
// `since` : version de la liste où la chaîne est apparue. Les listes déjà personnalisées dans le dashboard la reçoivent une fois.
const RL = [
  { login: 'rocketleague', label: 'Rocket League · principal', lang: 'EN', role: 'Officiel' },
  { login: 'rlesports', label: 'Rocket League · secondaire', lang: 'EN', role: 'Officiel' },
  { login: 'rocketbaguette', label: 'Rocket Baguette', lang: 'FR', role: 'Officiel' },
  { login: 'itachi', label: 'itachi', lang: 'FR', role: 'Co-stream' },
  { login: 'squeezie', label: 'Squeezie', lang: 'FR', role: 'Co-stream', since: 2 },
  { login: 'fuury_off', label: 'Fuury', lang: 'FR', role: 'Co-stream', since: 3 },
  { login: 'jamaicancoconut', label: 'Jamaican Coconut', lang: 'EN', role: 'Co-stream', since: 2 },
  { login: 'retalsrl', label: 'Retals', lang: 'EN', role: 'Co-stream', since: 3 },
  { login: 'rhinocast', label: 'Rhinocast', lang: 'EN', role: 'Co-stream', since: 2 },
  { login: 'chiefbeef_rl', label: 'Chief Beef', lang: 'EN', role: 'Co-stream', since: 3 },
  { login: 'w1llyv', label: 'W1llyv', lang: 'EN', role: 'Co-stream', since: 2 },
  { login: 'feer', label: 'Feer', lang: 'EN', role: 'Co-stream', since: 2 },
  { login: 'rocketstreetlive', label: 'Rocket Street', lang: 'ES', role: 'Co-stream', since: 4 },
  { login: 'raketenligalive', label: 'Raketenliga', lang: 'DE', role: 'Co-stream', since: 4 },
].map(c => ({ ...c, game: 'rl' }));
// Co-streamers français et anglophones de chaque équipe, annoncés par Riot pour la LEC 2026
// (lolesports.com/fr-FR/news/2026-lec-talent-broadcast-partners-and-co-streamers). Clé : code de l'équipe.
const TEAM = {
  lol: {
    KC: [{ login: 'kamet0', label: 'Kameto', lang: 'FR' }],
    VIT: [{ login: 'peaxy', label: 'Peaxy', lang: 'FR' }, { login: 'troubleinc', label: 'Troubleinc', lang: 'EN' }],
    G2: [{ login: 'skyyart', label: 'Skyyart', lang: 'FR' }, { login: 'traytonlol', label: 'Trayton', lang: 'FR' }, { login: 'jankos', label: 'Jankos', lang: 'EN' }, { login: 'caltys', label: 'Caltys', lang: 'EN' }],
    SHFT: [{ login: 'zaboutine', label: 'Zaboutine', lang: 'FR' }],
  },
};
// Rocket League : diffusions officielles dans la langue d'une équipe (guide rocketleague.com du Kick-Off 2027).
// Elles accompagnent les matchs de cette équipe sans être présentées comme ses co-streamers.
const LANG_CASTS = {
  rocketbaguette: { label: 'Rocket Baguette', lang: 'FR' },
  rosdri_twitch: { label: 'Rosdri', lang: 'ES' },
  rocketleaguesam: { label: 'Rocket League SAM', lang: 'PT' },
  svenskaraketligan: { label: 'Svenska Raketligan', lang: 'SV' },
  celorde: { label: 'Celorde', lang: 'PT' },
  firewall: { label: 'Firewall', lang: 'PT' },
};
const cast = login => ({ login, ...LANG_CASTS[login] });
const SAM = () => ['rocketleaguesam', 'celorde', 'firewall'].map(cast);
// Kameto (KC), Squeezie et Gotaga (M8) viennent des réglages généraux du dashboard.
TEAM.rl = {
  KC: [cast('rocketbaguette')],
  M8: [cast('rocketbaguette')],
  VIT: [{ login: 'fuury_off', label: 'Fuury', lang: 'FR' }, cast('rocketbaguette')],
  TH: [{ login: 'rxiirl', label: 'Rxii', lang: 'ES' }, cast('rosdri_twitch')],
  FUR: [{ login: 'dudsmelow', label: 'Duds', lang: 'PT' }, ...SAM()],
  FAZE: SAM(),
  PCS: SAM(),
  NIP: [cast('svenskaraketligan')],
};
const LANGS = ['FR', 'EN', 'ES', 'PT', 'SV', 'DE'];
const VERSION = 4;
// Anciens pseudos erronés encore présents dans des réglages enregistrés. Rosdri (espagnol) n'est plus une chaîne générale.
const FIXED = { fuury: 'fuury_off', retals: 'retalsrl', chiefbeef: 'chiefbeef_rl', rosdri: '' };
module.exports = [...VAL, ...LOL, ...FN, ...RL];
module.exports.VERSION = VERSION;
module.exports.TEAM = TEAM;
module.exports.FIXED = FIXED;
module.exports.LANG_CASTS = LANG_CASTS;
module.exports.LANGS = LANGS;
