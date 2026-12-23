// Planning partagé : une ligne par personne sur ordinateur, une liste jour après jour sur téléphone.

import { $, html, mount, on } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { addMonths, capitalize, lastDay, monthName, period, today, weekday, weekdayDate } from '../core/format.js';
import { enabledTypes, isAdmin, me, prefs, state, typeOf } from '../core/state.js';
import { emptyState } from '../parts/bits.js';

export const title = 'Planning';
export const live = true;
const LETTERS = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
const isPhone = () => matchMedia('(max-width: 760px)').matches;

const describe = (e) => `${e.name} : ${typeOf(e.type).label}, ${period(e)}${e.status === 'pending' ? ' (en attente de réponse)' : ''}`;

/** Barre d'une absence, à la demi-journée près. */
function bar(e, month, days) {
  const first = `${month}-01`;
  const last = lastDay(month);
  const from = e.start_date < first ? 1 : (Number(e.start_date.slice(8)) - 1) * 2 + (e.start_period === 'pm' ? 2 : 1);
  const to = e.end_date > last ? days.length * 2 + 1 : Number(e.end_date.slice(8)) * 2 + (e.end_period === 'am' ? 0 : 1);
  const t = typeOf(e.type);
  const cls = [e.status === 'pending' && 'is-pending', e.start_date < first && 'from-before', e.end_date > last && 'goes-on'].filter(Boolean).join(' ');
  return html`<span class="bar-abs ${cls}" style="--c:${t.color};--ink:${t.ink};grid-column:${from}/${to}" title="${describe(e)}">${to - from >= 4 ? t.short : ''}</span>`;
}

function grid(data, month, users) {
  const t = today();
  const holidays = Object.fromEntries(data.holidays.map((h) => [h.date, h.label]));
  const days = Array.from({ length: Number(lastDay(month).slice(8)) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const cls = (d) => [[0, 6].includes(weekday(d)) && 'is-weekend', holidays[d] && 'is-holiday', d === t && 'is-today'].filter(Boolean).join(' ');
  const away = (d) => data.events.filter((e) => e.status === 'approved' && e.start_date <= d && e.end_date >= d).length;
  const byUser = {};
  for (const e of data.events) (byUser[e.user_id] ||= []).push(e);
  const track = html`<div class="plan-days" aria-hidden="true">${days.map((d) => html`<i class="${cls(d)}"></i>`)}</div>`;
  return html`<div class="plan-scroll"><div class="plan" style="--n:${days.length}" role="table" aria-label="Absences de ${monthName(month)}">
    <div class="plan-row plan-header" role="row"><div class="plan-name" role="columnheader">Salarié</div><div class="plan-heads">${days.map(
      (d) => html`<span class="${cls(d)}" role="columnheader" title="${holidays[d] || ''}"><small>${LETTERS[weekday(d)]}</small>${Number(d.slice(8))}</span>`
    )}</div></div>
    ${users.map(
      (u) => html`<div class="plan-row ${u.id === me().id && 'is-me'}" role="row"><div class="plan-name" role="rowheader">${u.last_name} <span>${u.first_name}</span></div>
        <div class="plan-track" role="cell">${track}<div class="plan-bars">${(byUser[u.id] || []).map((e) => bar(e, month, days))}</div><span class="sr">${(byUser[u.id] || []).map(describe).join(' ; ') || 'aucune absence'}</span></div></div>`
    )}
    <div class="plan-row plan-total" role="row"><div class="plan-name" role="rowheader">Absents</div><div class="plan-heads">${days.map((d) => html`<span class="${cls(d)}" role="cell">${[0, 6].includes(weekday(d)) || holidays[d] ? '' : away(d) || ''}</span>`)}</div></div>
  </div></div>`;
}

/** Vue en liste : chaque absence du mois, dans l'ordre des dates. */
function list(data) {
  const t = today();
  const events = [...data.events].sort((a, b) => a.start_date.localeCompare(b.start_date) || a.name.localeCompare(b.name));
  const now = events.filter((e) => e.start_date <= t && e.end_date >= t);
  const rest = events.filter((e) => !now.includes(e));
  const line = (e) => html`<li class="line" style="--c:${typeOf(e.type).color}"><div><strong>${e.name}${e.user_id === me().id && ' (moi)'}</strong><span>${capitalize(period(e))}</span></div><div class="line-end"><span class="muted small">${e.type === 'absence' ? '' : typeOf(e.type).label}</span>${e.status === 'pending' && html`<span class="tag tag-pending">${icon('clock')}En attente</span>`}</div></li>`;
  if (!events.length && !data.holidays.length) return emptyState('Personne n’est absent ce mois-ci', '');
  return html`<div class="stack-lg">
    ${now.length > 0 && html`<section><h3>Absents aujourd'hui</h3><ul class="lines">${now.map(line)}</ul></section>`}
    ${rest.length > 0 && html`<section><h3>${now.length ? 'Les autres absences du mois' : 'Absences du mois'}</h3><ul class="lines">${rest.map(line)}</ul></section>`}
    ${data.holidays.length > 0 && html`<p class="muted small">${data.holidays.map((h) => `${h.label} : ${weekdayDate(h.date)}`).join(' · ')}</p>`}
  </div>`;
}

export async function render(root) {
  state.planningMonth ||= today().slice(0, 7);
  state.planningView ||= prefs.get('planning') || (isPhone() ? 'liste' : 'grille');
  let data;

  function draw() {
    const month = state.planningMonth;
    const view = state.planningView;
    const withAbsence = new Set(data.events.map((e) => e.user_id));
    const users = state.planningOnlyAbsent ? data.users.filter((u) => withAbsence.has(u.id)) : data.users;
    const legend = isAdmin() ? enabledTypes() : [typeOf('absence'), ...enabledTypes()];
    mount(
      root,
      html`<header class="page-head"><h1>Planning</h1><button type="button" class="btn btn-ghost no-print" id="print">${icon('print')}Imprimer</button></header>
        <section class="card planning">
          <div class="toolbar no-print">
            <div class="stepper"><button type="button" class="btn-icon" data-step="-1" aria-label="Mois précédent">${icon('left')}</button><h2 aria-live="polite">${capitalize(monthName(month))}</h2><button type="button" class="btn-icon" data-step="1" aria-label="Mois suivant">${icon('right')}</button></div>
            ${month !== today().slice(0, 7) && html`<button type="button" class="btn btn-ghost btn-sm" data-step="0">Revenir à ce mois</button>`}
            <span class="spacer"></span>
            ${view === 'grille' && html`<label class="check"><input type="checkbox" id="only" ${state.planningOnlyAbsent && html`checked`}> Seulement les absents</label>`}
            <div class="segmented" role="radiogroup" aria-label="Présentation">${[['grille', 'Grille', 'grid'], ['liste', 'Liste', 'list']].map(([v, l, i]) => html`<label><input type="radio" name="view" value="${v}" ${view === v && html`checked`}><span>${icon(i)}${l}</span></label>`)}</div>
          </div>
          <h2 class="print-only">Absences – ${monthName(month)}</h2>
          ${view === 'liste' ? list(data) : users.length ? grid(data, month, users) : emptyState('Personne n’est absent ce mois-ci', 'Décochez « Seulement les absents » pour voir toute l’équipe.')}
          ${view === 'grille' && html`<p class="legend">${legend.map((t) => html`<span class="kind" style="--c:${t.color}">${t.code === 'absence' ? 'Collègue absent' : isAdmin() ? t.label : `Moi : ${t.label.toLowerCase()}`}</span>`)}<span class="kind is-pending" style="--c:#55606A">En attente de réponse</span><span class="lg-holiday">Jour férié</span></p>`}
        </section>`
    );
    // Sur un écran étroit, la grille s'ouvre sur la semaine en cours
    const box = $('.plan-scroll', root);
    const now = $('.plan-header .is-today', root);
    if (box && now) requestAnimationFrame(() => (box.scrollLeft = Math.max(0, now.offsetLeft - box.clientWidth / 2)));
  }

  async function load() {
    const m = state.planningMonth;
    data = await api.get(`/planning?from=${m}-01&to=${lastDay(m)}`);
    draw();
  }

  await load();
  on(root, 'click', '[data-step]', (e, b) => {
    const step = Number(b.dataset.step);
    state.planningMonth = step ? addMonths(state.planningMonth, step) : today().slice(0, 7);
    load().then(() => $(`[data-step="${step}"]`, root)?.focus());
  });
  on(root, 'click', '#print', () => {
    if (state.planningView !== 'grille') {
      state.planningView = 'grille';
      draw();
    }
    window.print();
  });
  root.addEventListener('change', (e) => {
    if (e.target.id === 'only') state.planningOnlyAbsent = e.target.checked;
    else if (e.target.name === 'view') {
      state.planningView = e.target.value;
      prefs.set('planning', state.planningView);
    } else return;
    draw();
  });
}

