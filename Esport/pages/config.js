function makeEsportConfig(settings, escapeHtml) {
  const { defaults, competitions, teams, enabled } = settings;
  const label = 'Esport';

  function render(profile) {
    const header = '<h1>Esport</h1><p class="sub">Suis les matchs de Valorant, League of Legends et Fortnite. Les directs Twitch utilisent les réglages vidéo de ton profil.</p>';
    if (!enabled) return header + '<p class="note">L’administrateur doit activer Esport sur ce serveur.</p>';
    if (!competitions.length) return header + '<p class="note">Aucune compétition Esport n’est proposée sur ce serveur.</p>';

    const choices = competitions.map(c =>
      '<label class="ad-mode"><input data-es-comp type="checkbox" value="' + escapeHtml(c.id) + '"'
      + (!profile.comps || profile.comps.includes(c.id) ? ' checked' : '')
      + '><span><b>' + escapeHtml(c.name) + '</b><span class="hint">' + escapeHtml(c.desc) + '</span></span></label>').join('');
    const teamsList = teams.map(team => '<option value="' + escapeHtml(team) + '"></option>').join('');
    const languages = [['FR', 'Français'], ['EN', 'Anglais'], ['all', 'Toutes']].map(([id, name]) =>
      '<option value="' + id + '"' + (profile.lang === id ? ' selected' : '') + '>' + name + '</option>').join('');

    return header + '<div class="grid"><label><input id="es-enabled" type="checkbox"' + (profile.enabled ? ' checked' : '') + '> Ajouter les catalogues Esport</label>'
      + '<div class="grid" id="es-prefs"' + (profile.enabled ? '' : ' hidden') + '>'
      + '<fieldset class="ad-modes"><legend class="lab">Compétitions</legend><div class="ad-mode-list">' + choices + '</div></fieldset>'
      + '<div class="row"><label for="es-team" class="lab">Équipes ou structures favorites</label>'
      + '<input id="es-team" type="text" list="es-teams" placeholder="Ex. Karmine Corp, Fnatic" maxlength="490" value="' + escapeHtml(profile.teams.join(', ')) + '">'
      + '<datalist id="es-teams">' + teamsList + '</datalist><span class="hint">Sépare les noms par des virgules.</span></div>'
      + '<div class="row"><label for="es-lang" class="lab">Langue préférée</label><select id="es-lang">' + languages + '</select></div>'
      + '<label><input id="es-score" type="checkbox"' + (profile.score ? ' checked' : '') + '> Afficher les scores et classements</label></div></div>';
  }

  function bind(profile) {
    const toggle = document.getElementById('es-enabled');
    if (!toggle) return;
    toggle.onchange = () => {
      profile.enabled = toggle.checked;
      document.getElementById('es-prefs').hidden = !profile.enabled;
    };
    const choices = [...document.querySelectorAll('[data-es-comp]')];
    const ids = new Set(choices.map(choice => choice.value));
    for (const choice of choices) {
      choice.onchange = () => {
        const hidden = (profile.comps || []).filter(id => !ids.has(id));
        profile.comps = hidden.concat(choices.filter(c => c.checked).map(c => c.value));
      };
    }
    document.getElementById('es-team').oninput = e => {
      profile.teams = e.target.value.split(',').map(team => team.trim()).filter(Boolean).slice(0, 12);
    };
    document.getElementById('es-lang').onchange = e => { profile.lang = e.target.value; };
    document.getElementById('es-score').onchange = e => { profile.score = e.target.checked; };
  }

  return {
    label,
    load: profile => ({ ...defaults, ...profile }),
    render,
    bind,
    summary: profile => [label, enabled && profile.enabled ? 'Activé' : 'Désactivé'],
  };
}
