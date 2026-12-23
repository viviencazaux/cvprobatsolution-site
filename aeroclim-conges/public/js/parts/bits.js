// Petits éléments réutilisés : pastilles de type et de statut, compteurs.

import { html } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { num, period, plural, unitName, capitalize } from '../core/format.js';
import { state, types, typeOf } from '../core/state.js';
import { alertBox } from '../core/ui.js';

export const STATUS = {
  pending: { label: 'En attente', icon: 'clock' },
  approved: { label: 'Acceptée', icon: 'ok' },
  refused: { label: 'Refusée', icon: 'refused' },
  cancelled: { label: 'Annulée', icon: 'cancelled' },
};
export const statusTag = (s) => html`<span class="tag tag-${s}">${icon(STATUS[s].icon)}${STATUS[s].label}</span>`;
export const typeTag = (code) => html`<span class="kind" style="--c:${typeOf(code).color}">${typeOf(code).label}</span>`;

/** « 10 jours ouvrables » : l'unité dépend du type d'absence et des réglages. */
export const daysOf = (r) => html`<span class="nowrap"><strong>${num(r.days)}</strong> ${plural(r.days, 'jour')} ${unitName(typeOf(r.type).unit, r.days)}</span>`;

/** Compteurs de l'année : uniquement les jours posés (les droits sont gérés par la caisse CIBTP). */
export function counters(data, yearSelect) {
  const { byType, year } = data;
  const cp = byType.cp;
  const unit = state.session.leaveSettings.cpDayMode;
  const others = types().filter((t) => t.code !== 'cp' && byType[t.code] && byType[t.code].taken + byType[t.code].upcoming + byType[t.code].pending > 0);
  return html`<section class="card counters" aria-labelledby="counters-title">
    <header class="card-head"><h2 id="counters-title">Mon année</h2>${yearSelect}</header>
    <div class="counter-main"><b>${num(cp.taken)}</b><p><strong>${plural(cp.taken, 'jour')} de congés payés pris</strong><br><small>comptés en jours ${unit === 'ouvrables' ? 'ouvrables, du lundi au samedi' : 'ouvrés, du lundi au vendredi'}</small></p></div>
    <dl class="counter-rows">
      <div><dt>À venir, acceptés</dt><dd>${num(cp.upcoming)}</dd></div>
      <div><dt>En attente de réponse</dt><dd>${num(cp.pending)}</dd></div>
    </dl>
    ${others.length
      ? html`<h3>Autres absences</h3><dl class="counter-rows">${others.map((t) => {
          const c = byType[t.code];
          return html`<div><dt><span class="kind" style="--c:${t.color}">${t.label}</span></dt><dd>${num(c.taken + c.upcoming)}${c.pending > 0 && html` <small>+ ${num(c.pending)} en attente</small>`}</dd></div>`;
        })}</dl>`
      : html`<p class="muted small">Aucune autre absence en ${year}.</p>`}
    <p class="card-foot">Vos droits à congés sont calculés et payés par la caisse des congés du BTP (CIBTP) : votre solde est sur son site. Ici, on compte les jours posés.</p>
  </section>`;
}

/** Pour qui utilise encore l'adresse provisoire du serveur, une fois l'adresse définitive en service. */
export const movedNote = () => {
  const url = state.session?.moveTo;
  return url && html`<div class="note note-info moved">${icon('info')}<div><p><strong>L'application a maintenant son adresse définitive : ${url.replace(/^https?:\/\//, '')}</strong><br>Utilisez-la à partir de maintenant et mettez-la dans vos favoris.</p></div><a class="btn btn-ghost btn-sm" href="${url}">Y aller</a></div>`;
};

/** Écran vide, avec le pingouin. */
export const emptyState = (title, text, action = '') => html`<div class="empty"><img src="/img/pingouin.webp" width="232" height="344" alt=""><div><h3>${title}</h3>${text && html`<p>${text}</p>`}${action}</div></div>`;

/** Menus du valideur prioritaire et du second valideur : jamais deux fois la même personne. */
export function keepDistinct(first, second) {
  [...second.options].forEach((o) => (o.disabled = Boolean(o.value) && o.value === first.value));
  if (second.value && second.value === first.value) second.value = [...second.options].find((o) => o.value && !o.disabled)?.value || '';
}

/** Alerte : une autre personne de l'équipe est absente en même temps. Elle informe, sans bloquer. */
export const teamAlert = (team, list, note = '') =>
  list?.length > 0 && alertBox('warning', html`<p><strong>${new Set(list.map((t) => t.user_id)).size > 1 ? 'Des coéquipiers sont absents' : 'Un coéquipier est absent'} en même temps (${team})</strong></p>
    <ul class="team-alert">${list.map((t) => html`<li>${t.name} : ${period(t)}${t.status === 'pending' && ', demande en attente'}</li>`)}</ul>${note && html`<p>${note}</p>`}`);

export const people = (list, max = 6) => {
  const names = [...new Set(list.map((p) => p.name))];
  return names.length > max ? `${names.slice(0, max).join(', ')} et ${names.length - max} autres` : names.join(', ');
};
export { capitalize };
