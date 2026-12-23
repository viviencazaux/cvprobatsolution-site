// Formulaire d'absence : demande d'un salarié, ou saisie directe par un administrateur (une ou plusieurs personnes).

import { $, $$, debounce, html, mount } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { fold, num, period, plural, unitName } from '../core/format.js';
import { enabledTypes, me, typeOf } from '../core/state.js';
import { alertBox, busy } from '../core/ui.js';
import { clearCalendarCache, createCalendar } from './calendar.js';
import { keepDistinct, people as nameList, teamAlert } from './bits.js';

/**
 * @param {HTMLElement} root
 * @param {object} o
 * @param {'self'|'admin'} o.mode
 * @param {object[]} [o.employees]    salariés proposés (mode admin)
 * @param {number[]} [o.selected]     salariés déjà cochés (mode admin)
 * @param {(result: object) => void} o.onDone
 */
export async function mountAbsenceForm(root, { mode, employees = [], selected = [], onDone }) {
  const admin = mode === 'admin';
  const validators = admin ? null : await api.get('/validators');
  const choice = validators?.validators.length > 1;
  const chosen = new Set(selected);
  const option = (a, id) => html`<option value="${a.id}" ${a.id === id && html`selected`}>${a.name}</option>`;

  mount(
    root,
    html`<form class="absence ${admin && 'absence-admin'}" novalidate>
      <div class="absence-fields">
        ${admin &&
        html`<fieldset class="block"><legend>Pour qui ?</legend>
          <div class="picker"><div class="picker-head"><div class="input-wrap input-search">${icon('search')}<input type="search" id="p-search" placeholder="Chercher une personne" aria-label="Chercher une personne"></div>
            <button type="button" class="btn btn-ghost btn-sm" id="p-all">Tout le monde</button></div>
          <div class="picker-list">${employees.map(
            (u) => html`<label class="check" data-name="${fold(`${u.last_name} ${u.first_name}`)}"><input type="checkbox" name="person" value="${u.id}" ${chosen.has(u.id) && html`checked`}> <span>${u.last_name} ${u.first_name}</span></label>`
          )}</div>
          <p class="picker-count" id="p-count" aria-live="polite"></p></div>
        </fieldset>`}
        <fieldset class="block"><legend>Quel type d'absence ?</legend>
          <div class="kinds">${enabledTypes().map(
            (t, i) => html`<label style="--c:${t.color}"><input type="radio" name="type" value="${t.code}" ${i === 0 && html`checked`}><span>${t.label}</span></label>`
          )}</div>
        </fieldset>
        <fieldset class="block"><legend>Quelles dates ?</legend>
          <div class="dates">
            <div class="field"><label for="f-start">Du</label><input type="date" id="f-start" name="start_date" min="2020-01-01" max="2100-12-31" required></div>
            <div class="field"><label for="f-end">Au (inclus)</label><input type="date" id="f-end" name="end_date" min="2020-01-01" max="2100-12-31" required></div>
          </div>
          <div id="f-calendar"></div>
          <div id="f-halves" class="halves" hidden></div>
        </fieldset>
        <div class="block field"><label for="f-comment" class="legend">Un commentaire ? <small>facultatif</small></label>
          <textarea id="f-comment" name="comment" rows="3" maxlength="500" placeholder="${admin ? 'Exemple : fermeture annuelle' : 'Une précision utile pour la personne qui valide'}"></textarea></div>
      </div>
      <aside class="absence-summary"><div id="f-summary" aria-live="polite"></div>
        ${!admin &&
        html`<fieldset class="block"><legend>Qui doit valider ?</legend>
          <div class="validators">
            <div class="field"><label for="validator_id">${choice ? 'Valideur prioritaire' : 'Valideur'}</label><select id="validator_id" name="validator_id">${validators.validators.map((v) => option(v, validators.defaultPrimary))}</select></div>
            <div class="field" ${!choice && html`hidden`}><label for="backup_validator_id">Second valideur</label><select id="backup_validator_id" name="backup_validator_id"><option value="">Personne d'autre</option>${validators.validators.map((v) => option(v, validators.defaultBackup))}</select></div>
          </div>
          <p class="field-help">${choice ? 'Les deux personnes sont prévenues. La seconde peut répondre si la première est absente.' : 'Cette personne est prévenue de votre demande.'}</p>
        </fieldset>`}
        ${!admin && !me().on_planning && html`<p class="field-help">Votre compte n'est affiché ni dans le planning ni dans la paie : cette absence n'y apparaîtra pas.</p>`}
        <div id="f-error" aria-live="polite"></div>
        <button type="submit" class="btn btn-primary btn-lg" id="f-submit" disabled>${admin ? "Enregistrer l'absence" : 'Envoyer ma demande'}</button>
        ${admin && html`<p class="muted small">L'absence est acceptée d'office et la personne est prévenue.</p>`}
      </aside>
    </form>`
  );

  const form = $('form', root);
  const submit = $('#f-submit', form);
  const halves = { mode: 'full', startPm: false, endAm: false };
  let preview = null;
  let ticket = 0;

  // ---------- Dates ----------
  const calendar = createCalendar($('#f-calendar', form), {
    showMine: !admin,
    onChange(start, end) {
      form.start_date.value = start;
      form.end_date.value = end;
      drawHalves();
      refresh();
    },
  });
  form.addEventListener('change', (e) => {
    if (e.target === form.start_date || e.target === form.end_date) {
      const { start_date: s, end_date: f } = form;
      if (s.value && (!f.value || f.value < s.value)) {
        if (e.target === f && f.value) s.value = f.value;
        else f.value = s.value;
      }
      if (s.value) calendar.set(s.value, f.value);
      drawHalves();
    }
  });

  /** Demi-journées : la question change selon qu'on pose un seul jour ou plusieurs. */
  function drawHalves() {
    const box = $('#f-halves', form);
    const { value: s } = form.start_date;
    const { value: f } = form.end_date;
    box.hidden = !s || !f;
    if (box.hidden) return;
    if (s === f) {
      mount(
        box,
        html`<div class="segmented" role="radiogroup" aria-label="Durée">${[['full', 'Journée entière'], ['am', 'Matin'], ['pm', 'Après-midi']].map(
          ([v, l]) => html`<label><input type="radio" name="half" value="${v}" ${halves.mode === v && html`checked`}><span>${l}</span></label>`
        )}</div>`
      );
    } else {
      mount(
        box,
        html`<label class="check"><input type="checkbox" name="start_pm" ${halves.startPm && html`checked`}> ${admin ? "Le premier jour, absence l'après-midi seulement" : "Le premier jour, je pars seulement l'après-midi"}</label>
          <label class="check"><input type="checkbox" name="end_am" ${halves.endAm && html`checked`}> ${admin ? 'Le dernier jour, absence le matin seulement' : "Le dernier jour, je reviens dès l'après-midi"}</label>`
      );
    }
  }

  function values() {
    const single = form.start_date.value === form.end_date.value;
    if (single) halves.mode = form.elements.half?.value || halves.mode;
    else {
      halves.startPm = Boolean($('[name=start_pm]', form)?.checked);
      halves.endAm = Boolean($('[name=end_am]', form)?.checked);
    }
    return {
      type: form.elements.type.value,
      start_date: form.start_date.value,
      end_date: form.end_date.value,
      start_period: (single ? halves.mode === 'pm' : halves.startPm) ? 'pm' : 'full',
      end_period: (single ? halves.mode === 'am' : halves.endAm) ? 'am' : 'full',
      comment: form.comment.value,
      ...(admin ? {} : { validator_id: form.validator_id.value, backup_validator_id: form.backup_validator_id.value }),
    };
  }

  // ---------- Personnes (mode administrateur) ----------
  function readPeople() {
    chosen.clear();
    $$('[name=person]:checked', form).forEach((c) => chosen.add(Number(c.value)));
    const n = chosen.size;
    $('#p-count', form).textContent = n ? `${n} ${plural(n, 'personne choisie', 'personnes choisies')}` : 'Aucune personne choisie';
    $('#p-all', form).textContent = n === employees.length ? 'Personne' : 'Tout le monde';
  }
  if (admin) {
    readPeople();
    $('#p-search', form).addEventListener('input', (e) => {
      const q = fold(e.target.value);
      $$('.picker-list label', form).forEach((l) => (l.hidden = !l.dataset.name.includes(q)));
    });
    $('#p-search', form).addEventListener('keydown', (e) => e.key === 'Enter' && e.preventDefault());
    $('#p-all', form).addEventListener('click', () => {
      const all = chosen.size !== employees.length;
      $$('[name=person]', form).forEach((c) => (c.checked = all));
      readPeople();
      refresh();
    });
    // Personnes déjà choisies visibles tout de suite
    $('.picker-list input:checked', form)?.closest('label').scrollIntoView({ block: 'nearest' });
  }

  if (!admin) {
    const distinct = () => keepDistinct(form.validator_id, form.backup_validator_id);
    form.validator_id.addEventListener('change', distinct);
    distinct();
  }

  // ---------- Récapitulatif ----------
  function drawSummary(error = '') {
    const v = values();
    const box = $('#f-summary', form);
    if (!v.start_date) {
      mount(box, html`<h2>${admin ? "L'absence" : 'Votre demande'}</h2><p class="muted">Choisissez les dates dans le calendrier : un clic pour le premier jour, un autre pour le dernier.</p>`);
      submit.disabled = true;
      return;
    }
    const others = preview?.colleagues || [];
    mount(
      box,
      html`<h2>${admin ? "L'absence" : 'Votre demande'}</h2>
        <p class="sum-kind"><span class="kind" style="--c:${typeOf(v.type).color}">${typeOf(v.type).label}</span></p>
        <p class="sum-period">${period(v).replace(/^./, (c) => c.toUpperCase())}</p>
        ${preview && html`<p class="sum-days"><b>${num(preview.days)}</b> <span>${plural(preview.days, 'jour')} ${unitName(preview.unit, preview.days)}<small>${preview.unit === 'ouvrables' ? 'du lundi au samedi, sans les jours fériés' : 'du lundi au vendredi, sans les jours fériés'}</small></span></p>`}
        ${error && alertBox('error', html`<p>${error}</p>`)}
        ${preview?.warnings.map((w) => alertBox(preview.blocking ? 'error' : 'warning', html`<p>${w}</p>`))}
        ${preview && teamAlert(preview.team, preview.teammates, admin || preview.blocking ? '' : 'Vous pouvez quand même envoyer votre demande : la personne qui valide verra cette alerte.')}
        ${preview && others.length > 0 && html`<p class="sum-others">${icon('users')}<span>Déjà ${others.length > 1 ? 'absents' : 'absent'} pendant cette période : ${nameList(others)}.</span></p>`}`
    );
    submit.disabled = !preview || preview.blocking || (admin && !chosen.size);
    if (admin) submit.textContent = chosen.size > 1 ? `Enregistrer pour ${chosen.size} personnes` : "Enregistrer l'absence";
  }

  const fetchPreview = debounce(async () => {
    const v = values();
    if (!v.start_date || !v.end_date) return;
    const mine = ++ticket;
    try {
      const target = admin ? (chosen.size === 1 ? { user_id: [...chosen][0] } : { ignore_overlap: true }) : {};
      const result = await api.post('/requests/preview', { ...v, ...target });
      if (mine !== ticket) return;
      preview = result;
      drawSummary();
    } catch (err) {
      if (mine !== ticket) return;
      preview = null;
      drawSummary(err.message);
    }
  }, 160);
  function refresh() {
    mount($('#f-error', form), '');
    drawSummary();
    fetchPreview();
  }
  form.addEventListener('change', (e) => {
    if (e.target.name === 'person') readPeople();
    if (e.target.name !== 'comment') refresh();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    busy(submit, async () => {
      const v = values();
      const result = admin ? await api.post('/admin/requests', { ...v, user_ids: [...chosen] }) : await api.post('/requests', v);
      clearCalendarCache();
      onDone(result);
    }, { onError: (err) => mount($('#f-error', form), alertBox('error', html`<p>${err.message}</p>`)) }).then(() => submit.isConnected && drawSummary());
  });

  drawSummary();
}
