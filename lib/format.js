'use strict';
// Affichage des sources dans Stremio : chaque preset décide du nom (colonne de gauche) et des lignes (colonne de droite).
// Stremio n'accepte que du texte brut : tout passe par le contenu des lignes et les emojis. Lignes courtes (≈ 24 caractères).
const FORMATS = [
  { id: 'classique', label: 'Classique', desc: 'L\'affichage habituel : qualité, images par seconde et statut des pubs.' },
  { id: 'compact', label: 'Compact', desc: 'Une seule ligne par source : idéal sur TV ou téléphone.' },
  { id: 'detaille', label: 'Détaillé', desc: 'Chaque source indique aussi les spectateurs et le jeu en cours.' },
  { id: 'sans-emoji', label: 'Sans emoji', desc: 'Texte seul, pour les appareils qui affichent mal les emojis.' },
];
const IDS = FORMATS.map(f => f.id);
const DEFAULT = 'classique';

const tierOf = h => h >= 1440 ? 'Ultra HD' : h >= 1080 ? 'Full HD' : h >= 720 ? 'HD' : h >= 480 ? 'SD' : 'Éco';
const capTxt = cap => cap ? ' · max ' + cap + 'p' : ' · meilleure qualité';

const AD_LABELS = new Map([
  ['active', ['🛡️', 'Anti-pub actif', 'Anti-pub']],
  ['filtered', ['🛡️', 'Source anti-pub', 'Source anti-pub']],
  ['replay', ['📼', 'VOD · sans pub', 'Sans pub']],
  ['direct', ['⚠️', 'Direct · pubs possibles', 'Pubs possibles']],
]);
function adLabel(status, emoji, compact = false) {
  const label = AD_LABELS.get(status);
  if (!label) return '';
  const [icon, full, short] = label;
  return (emoji ? icon + ' ' : '') + (compact ? short : full);
}

// d : { kind: 'fixed' | 'auto' | 'audio', vod, short, rawName, h, fps, adStatus, viewers, game, cap, dur, when }
function render(id, d) {
  const f = IDS.includes(id) ? id : DEFAULT, vod = !!d.vod, res = !!d.h, tier = tierOf(d.h || 0);
  const emoji = f !== 'sans-emoji', compact = f === 'compact', ad = adLabel(d.adStatus, emoji, compact);
  const name = (d.brand || 'TwitchIO') + '\n' + (d.kind === 'auto' ? 'Auto' : d.kind === 'audio' ? 'Audio' : d.short);
  const fpsTxt = d.fps ? ' · ' + d.fps + ' images/s' : '';
  const out = lines => ({ name, title: lines.filter(Boolean).join('\n') });
  const live = emoji ? '🔴 En direct' + (d.viewers ? ' · ' + d.viewers + ' 👁' : '') : 'En direct' + (d.viewers ? ' · ' + d.viewers + ' vues' : '');
  const game = d.game ? (emoji ? '🎮 ' : 'Jeu : ') + d.game : '';
  // Rediffusion : « Rediffusion · 5 h 16 » en tête, puis la qualité ; le détaillé ajoute le jeu et la date
  const vodHead = (emoji ? '📼 ' : '') + 'Rediffusion' + (d.dur ? ' · ' + d.dur : '');
  const vodWhen = d.when ? (emoji ? '📅 ' : 'Diffusée ') + d.when : '';

  if (d.kind === 'audio') {
    const audio = emoji ? '🎧 Audio seul' : 'Audio seul';
    return out(compact ? [[audio, ad].filter(Boolean).join(' · ')] : [audio, ad]);
  }

  if (compact) {
    if (d.kind === 'auto') return out([vod ? '📼 Auto' + (d.dur ? ' · ' + d.dur : '') : [d.viewers ? '🔴 ' + d.viewers + ' 👁' : '🔴 En direct', ad].filter(Boolean).join(' · ')]);
    return out([vod ? '📼 ' + tier + (d.dur ? ' · ' + d.dur : '') : [res ? tier : '📺 ' + d.rawName, ad].filter(Boolean).join(' · ')]);
  }

  if (d.kind === 'auto') {
    if (vod) return out([vodHead, (emoji ? '✨ Auto' : 'Auto') + capTxt(d.cap), f === 'detaille' ? game : '', f === 'detaille' ? vodWhen : '']);
    return out([live, game, (emoji ? '✨ Auto' : 'Auto') + capTxt(d.cap), ad]);
  }

  // qualité fixe
  const q = res || vod ? (emoji ? '📺 ' : '') + tier + fpsTxt : (emoji ? '📺 ' : '') + d.rawName;
  if (vod) return out([vodHead, q, f === 'detaille' ? game : '', f === 'detaille' ? vodWhen : '']);
  if (f === 'detaille') return out([live, q, game, ad]);
  return out([q, ad]);
}

// Exemples affichés dans la page de configuration (aperçu en direct)
function samples() {
  const base = { short: '1080p60', rawName: '1080p60', h: 1080, fps: 60, adStatus: 'active', viewers: '12,3k', game: 'Just Chatting', cap: 0 };
  return FORMATS.map(f => ({ ...f, fixed: render(f.id, { ...base, kind: 'fixed' }), auto: render(f.id, { ...base, kind: 'auto' }) }));
}

module.exports = { FORMATS, IDS, DEFAULT, adLabel, render, samples };
