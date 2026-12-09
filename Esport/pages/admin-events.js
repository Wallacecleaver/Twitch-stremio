function esportEventEditor({ root, add, esc, toast }) {
  const dateFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const id = () => Math.random().toString(36).slice(2, 12);
  const field = (label, key, value, attrs = '') =>
    '<label>' + label + '<input data-field="' + key + '" value="' + esc(value || '') + '" ' + attrs + '></label>';
  const displayDate = value => {
    if (!value) return '';
    if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return value.replace(' ', 'T').length === 10 ? value + 'T00:00' : value.replace(' ', 'T');
    const instant = Date.parse(value.replace(' ', 'T'));
    return Number.isFinite(instant) ? dateFormat.format(instant).replace(' ', 'T') : '';
  };
  const fields = container => Object.fromEntries([...container.querySelectorAll('[data-field]')].map(e =>
    [e.dataset.field, e.dataset.original && e.value === e.dataset.display ? e.dataset.original : e.value.trim()]));

  function sessionRow(session = {}) {
    const row = document.createElement('div');
    row.className = 'es-session';
    row.dataset.id = session.id || id();
    row.innerHTML = '<div class="es-fields">'
      + field('Nom de la session', 'name', session.name, 'maxlength="40" placeholder="Jour 1"')
      + field('Phase', 'stage', session.stage, 'maxlength="30" placeholder="Finale"')
      + field('Début', 'start', '', 'type="datetime-local" step="1" required')
      + field('Fin facultative', 'end', '', 'type="datetime-local" step="1"')
      + '</div><button class="btn" type="button">Retirer la session</button>';
    for (const key of ['start', 'end']) {
      const input = row.querySelector('[data-field="' + key + '"]');
      input.value = displayDate(session[key]);
      input.dataset.display = input.value;
      input.dataset.original = session[key] || '';
    }
    row.querySelector('button').onclick = () => row.remove();
    return row;
  }

  function eventRow(event, competitions) {
    const row = document.createElement('details');
    row.dataset.id = event.id || id();
    row.open = !event.id;
    row.className = 'es-event';
    row.innerHTML = '<summary>' + esc(event.name || 'Nouvel événement') + '</summary><div class="es-fields es-event-fields">'
      + field('Nom de l’événement', 'name', event.name, 'maxlength="60" required')
      + '<label>Compétition<select data-field="comp">' + competitions.map(c =>
        '<option value="' + esc(c.id) + '"' + (event.comp === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></label>'
      + field('Logo HTTPS', 'logo', event.logo, 'type="url" maxlength="300"')
      + field('Chaînes Twitch (séparées par des virgules)', 'channels', event.channels?.join(', '), 'maxlength="215"')
      + '</div><div class="es-session-list es-list"></div>'
      + '<div class="es-row"><button type="button" class="btn" data-add-session>Ajouter une session</button>'
      + '<button type="button" class="btn" data-remove-event>Retirer l’événement</button></div>';
    const list = row.querySelector('.es-session-list');
    list.replaceChildren(...(event.sessions?.length ? event.sessions.map(sessionRow) : [sessionRow()]));
    const name = row.querySelector('[data-field="name"]');
    name.oninput = () => { row.querySelector('summary').textContent = name.value.trim() || 'Nouvel événement'; };
    row.querySelector('[data-add-session]').onclick = () => {
      if (list.children.length >= 30) return toast('30 sessions maximum.', true);
      const session = sessionRow();
      list.append(session);
      session.querySelector('input').focus();
    };
    row.querySelector('[data-remove-event]').onclick = () => row.remove();
    return row;
  }

  return {
    render(events, competitions) {
      const choices = competitions.filter(c => c.game === 'fn');
      root.replaceChildren(...events.map(event => eventRow(event, choices)));
      add.onclick = () => {
        if (root.children.length >= 30) return toast('30 événements maximum.', true);
        const row = eventRow({}, choices);
        root.append(row);
        row.querySelector('[data-field="name"]').focus();
      };
    },
    read() {
      return [...root.children].map(row => {
        const event = fields(row.querySelector('.es-event-fields'));
        const sessions = [...row.querySelector('.es-session-list').children].map(session => ({ id: session.dataset.id, ...fields(session) }));
        return { ...event, id: row.dataset.id, channels: event.channels.split(/[\s,]+/).filter(Boolean), sessions };
      });
    },
  };
}
