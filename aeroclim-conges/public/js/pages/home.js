// Accueil : ce qui vient, les compteurs de l'année, l'équipe cette semaine ; et pour les administrateurs, ce qui les attend.

import { $, html, mount } from '../core/dom.js';
import { api, refreshSession } from '../core/api.js';
import { icon } from '../core/icons.js';
import { capitalize, count, dateLong, period, plural, relativeDay, today, weekday, weekdayDate, shortDayMonth, weekdayShort, addDays } from '../core/format.js';
import { isAdmin, me, state, typeOf } from '../core/state.js';
import { toast, yearOptions } from '../core/ui.js';
import { counters, daysOf, emptyState, movedNote, statusTag } from '../parts/bits.js';
import { pendingCard, bindDecisions } from '../parts/pending.js';
import { updateShell } from '../parts/shell.js';

export const title = 'Accueil';
export const live = true;

/** Premier jour travaillé après une absence (week-ends sautés). */
function backOn(r) {
  if (r.end_period === 'am') return `l'après-midi du ${weekdayDate(r.end_date)}`;
  let d = addDays(r.end_date, 1);
  while ([0, 6].includes(weekday(d))) d = addDays(d, 1);
  return `le ${weekdayDate(d)}`;
}

function headline(upcoming) {
  const t = today();
  const current = upcoming.find((r) => r.status === 'approved' && r.start_date <= t && r.end_date >= t);
  if (current) return `Vous êtes en absence en ce moment. Retour prévu ${backOn(current)}.`;
  const next = upcoming.find((r) => r.status === 'approved' && r.start_date > t);
  if (next) return `Votre prochaine absence commence ${relativeDay(next.start_date)}, ${period(next, { year: next.start_date.slice(0, 4) !== t.slice(0, 4) })}.`;
  const waiting = upcoming.filter((r) => r.status === 'pending');
  if (waiting.length === 1) return `Votre demande ${period(waiting[0]).replace(/^le /, 'pour le ')} attend une réponse.`;
  if (waiting.length) return `${waiting.length} de vos demandes attendent une réponse.`;
  return "Vous n'avez pas d'absence prévue.";
}

const myRow = (r) => html`<li class="line" style="--c:${typeOf(r.type).color}"><div><strong>${typeOf(r.type).label}</strong><span>${capitalize(period(r))}</span></div><div class="line-end">${daysOf(r)}${statusTag(r.status)}</div></li>`;

function weekBoard(week) {
  const t = today();
  const all = new Set(week.flatMap((d) => d.absent.map((a) => a.user_id)));
  return html`<section class="card" aria-labelledby="week-title"><header class="card-head"><h2 id="week-title">L'équipe ${week[0].date > t ? 'la semaine prochaine' : 'cette semaine'}</h2><a class="link" href="#/planning">Voir le planning</a></header>
    ${all.size === 0
      ? html`<p class="muted">Personne n'est absent.</p>`
      : html`<ol class="week">${week.map(
          (d) => html`<li class="${d.date === t && 'is-today'} ${d.holiday && 'is-holiday'}"><h3>${capitalize(weekdayShort(d.date))} <span>${shortDayMonth(d.date)}</span></h3>
            ${d.holiday ? html`<p>${d.holiday}</p>` : d.absent.length ? html`<ul>${d.absent.slice(0, d.absent.length > 6 ? 5 : 6).map((a) => html`<li>${a.name}</li>`)}${d.absent.length > 6 && html`<li class="muted">et ${d.absent.length - 5} autres</li>`}</ul>` : html`<p class="muted">Tout le monde est là</p>`}</li>`
        )}</ol>`}
  </section>`;
}

/** Mot de passe à changer : montré à chacun, avant le reste. */
const personalTodos = () => (me().weak_password ? [['error', html`<strong>Votre mot de passe est facile à deviner.</strong> Choisissez-en un autre, sans votre nom ni celui de l'entreprise.`, '#/profil', 'Le changer']] : []);

/** Points à régler par l'administration, du plus gênant au moins gênant. */
function todoList(a) {
  const items = [];
  if (!a) return items;
  if (!a.mail.enabled) items.push(['error', html`<strong>Les e-mails ne partent pas encore.</strong> ${a.mail.address ? `Il manque le mot de passe de la boîte ${a.mail.address}.` : "Indiquez la boîte d'envoi pour prévenir les salariés et les valideurs."}`, '#/admin/parametres?section=emails', a.mail.address ? 'Le saisir' : 'Régler l’envoi']);
  else if (a.mail.failed || (a.mail.queued && a.mail.lastError)) items.push(['error', html`<strong>${count(a.mail.failed + a.mail.queued, 'e-mail')} en échec.</strong> ${a.mail.lastError}`, '#/admin/parametres?section=emails', 'Voir le détail']);
  if (a.credentialsFile) items.push(['warning', html`<strong>Le fichier des mots de passe provisoires existe toujours.</strong> Une fois les accès transmis, supprimez-le.`, '#/admin/parametres?section=etat', 'Le supprimer']);
  if (a.withoutEmail) items.push(['info', html`<strong>${count(a.withoutEmail, 'salarié')} sans adresse e-mail.</strong> Sans adresse, on n'est prévenu que dans l'application.`, '#/admin/salaries?filtre=sans-email', 'Compléter']);
  if (a.mail.enabled && a.neverConnected && a.neverConnected > a.withoutEmail) items.push(['info', html`<strong>${count(a.neverConnected, 'salarié')} jamais ${plural(a.neverConnected, 'connecté')}.</strong> Envoyez-leur l'invitation à créer leur mot de passe.`, '#/admin/salaries?filtre=jamais-connectes', 'Inviter']);
  return items;
}
const todos = (items) => items.length > 0 && html`<ul class="todos">${items.map(([kind, text, href, label]) => html`<li class="note note-${kind}">${icon(kind === 'info' ? 'info' : 'warning')}<div><p>${text}</p></div><a class="btn btn-ghost btn-sm" href="${href}">${label}</a></li>`)}</ul>`;

export async function render(root) {
  const thisYear = Number(today().slice(0, 4));
  const year = () => state.year || thisYear;
  const yearSelect = () => html`<select id="year" aria-label="Année">${yearOptions(year(), thisYear)}</select>`;

  async function draw() {
    const data = await api.get(`/home?year=${year()}`);
    const admin = isAdmin() && data.admin;
    const items = [...personalTodos(), ...todoList(admin)];
    mount(
      root,
      html`<section class="hero"><div><h1>Bonjour ${me().first_name}</h1><p class="hero-date">${capitalize(dateLong(today()))}</p><p class="hero-text">${headline(data.upcoming)}</p></div>
          <a class="btn btn-yellow btn-lg" href="#/nouvelle-demande">${icon('add')}Poser une absence</a></section>
        ${movedNote()}${todos(items.filter(([kind]) => kind === 'error'))}
        ${admin && (me().can_validate || admin.pendingCount > 0) && html`<section class="section" aria-labelledby="pending-title">
          <header class="section-head"><h2 id="pending-title">À valider${admin.pendingCount > 0 && html` <b class="count">${admin.pendingCount}</b>`}</h2>${admin.pendingCount > 0 && html`<a class="link" href="#/admin/demandes">Toutes les demandes</a>`}</header>
          ${admin.pending.length ? html`<div class="pending-list">${admin.pending.map(pendingCard)}</div>` : html`<p class="card quiet">${icon('ok')}Aucune demande en attente. La paie de ${admin.payroll.label} est ${admin.payroll.status === 'closed' ? 'clôturée' : 'en cours de saisie'}.</p>`}
        </section>`}
        ${todos(items.filter(([kind]) => kind !== 'error'))}
        <div class="columns">
          <div class="stack-lg">
            <section class="card" aria-labelledby="mine-title"><header class="card-head"><h2 id="mine-title">Mes absences à venir</h2>${data.upcoming.length > 0 && html`<a class="link" href="#/mes-demandes">Toutes mes demandes</a>`}</header>
              ${data.upcoming.length ? html`<ul class="lines">${data.upcoming.slice(0, 6).map(myRow)}</ul>` : emptyState('Rien de prévu', 'Posez vos dates quand vous voulez : la réponse arrive ici et par e-mail.')}
            </section>
            ${weekBoard(data.week)}
          </div>
          <div id="counters">${counters(data.counters, yearSelect())}</div>
        </div>`
    );
  }

  await draw();
  root.addEventListener('change', async (e) => {
    if (e.target.id !== 'year') return;
    state.year = Number(e.target.value);
    try {
      const data = await api.get(`/home?year=${state.year}`);
      mount($('#counters', root), counters(data.counters, yearSelect()));
      $('#year', root).focus();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  if (isAdmin()) {
    bindDecisions(root, async () => {
      await refreshSession();
      updateShell('#/');
      await draw();
    });
  }
}
