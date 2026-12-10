'use strict';
// Réglages Esport conservés dans le profil TwitchIO.
const RL_COMPS = [
  { id: 'rlopen', name: 'RLCS · Opens et qualifications', label: 'RLCS Opens', desc: 'Opens régionaux, tiebreakers et qualifications de dernière chance' },
  { id: 'rlmajor', name: 'RLCS · Majors', label: 'RLCS Majors', desc: 'Majors internationaux de Rocket League' },
  { id: 'rlworld', name: 'RLCS · Championnat du monde', label: 'RLCS Worlds', desc: 'Championnat du monde de Rocket League' },
  { id: 'rlclub', name: 'RLCS · Club Championship', label: 'RLCS Club Championship', desc: 'Saison 2027 : Kick-Off de Londres, Club League régionale, Club Finale et leurs qualifications' },
  { id: 'rlewc', name: 'Rocket League · Esports World Cup', label: 'EWC (Rocket League)', desc: 'Esports World Cup et qualifications Rocket League' },
].map(comp => ({ ...comp, game: 'rl' }));
const COMPS = [
  { id: 'emea', name: 'VCT EMEA', desc: 'Le championnat européen (Europe, Moyen-Orient, Afrique)' },
  { id: 'intl', name: 'VCT international', desc: 'Masters et Champions (le championnat du monde)' },
  { id: 'gc', name: 'Game Changers', desc: 'Game Changers Europe (EMEA) et championnat du monde' },
  { id: 'ewc', name: 'Esports World Cup', desc: 'Le tournoi Valorant de l\'EWC' },
  { id: 'lolw', name: 'Worlds & MSI (LoL)', desc: 'League of Legends : le championnat du monde, le MSI et le First Stand', game: 'lol' },
  { id: 'fnmajor', name: 'FNCS Majors et Solo (Fortnite)', desc: 'Fortnite : les Majors et la finale Solo du circuit FNCS (calendrier lu sur l\'API publique Osirion)', game: 'fn' },
  { id: 'fnworld', name: 'Championnat du monde (Fortnite)', desc: 'Fortnite : le Global Championship', game: 'fn' },
  { id: 'fnewc', name: 'Esports World Cup (Fortnite)', desc: 'Fortnite : le tournoi de l\'EWC', game: 'fn' },
  { id: 'lolewc', name: 'Esports World Cup (LoL)', desc: 'League of Legends : le tournoi de l\'EWC (affiché seulement s\'il est publié sur lolesports.com)', game: 'lol' },
  { id: 'lec', name: 'LEC (LoL)', desc: 'League of Legends : le championnat européen (LEC), avec ses splits', game: 'lol' },
  { id: 'lfl', name: 'LFL (LoL)', desc: 'League of Legends · La Ligue Française et ses splits', game: 'lol' },
  ...RL_COMPS,
];
const COMP_IDS = COMPS.map(c => c.id);
const LANGS = ['FR', 'EN', 'all'];
const DEFAULTS = { enabled: false, comps: null, teams: [], lang: 'FR', score: false };

function normalize(o) {
  const comps = Array.isArray(o?.comps) ? COMP_IDS.filter(id => o.comps.includes(id)) : null;
  const teams = Array.isArray(o?.teams) ? o.teams.filter(t => typeof t === 'string').map(t => t.replace(/[\u0000-\u001f<>"]/g, '').trim().slice(0, 40)).filter(Boolean) : [];
  return {
    enabled: o?.enabled === true,
    comps,
    teams: [...new Set(teams)].slice(0, 12),
    lang: LANGS.includes(o?.lang) ? o.lang : DEFAULTS.lang,
    score: o?.score === true,
  };
}

module.exports = { COMPS, COMP_IDS, RL_COMPS, DEFAULTS, normalize };
