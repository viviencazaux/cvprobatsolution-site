// Demande à valider : présentation, puis acceptation ou refus.

import { html, on } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { ago, capitalize, period, relativeDay } from '../core/format.js';
import { fullName, initials, me, typeOf } from '../core/state.js';
import { alertBox, askConfirm, busy, toast } from '../core/ui.js';
import { daysOf, people, teamAlert } from './bits.js';

export function pendingCard(r) {
  const mine = r.user_id === me().id;
  const role = r.validator_id === me().id ? 'first' : r.backup_validator_id === me().id ? 'second' : '';
  return html`<article class="request" data-id="${r.id}" data-name="${fullName(r)}">
    <header><i class="avatar" aria-hidden="true">${initials(r)}</i><div><h3>${fullName(r)}</h3><p class="muted small">Demandé ${ago(r.created_at)}${role !== 'first' && r.validator_name && ` · à valider par ${r.validator_name}`}</p></div>
      ${role === 'first' ? html`<span class="tag tag-first">À vous en priorité</span>` : role === 'second' && html`<span class="tag tag-second">Second valideur</span>`}</header>
    <p class="request-what"><span class="kind" style="--c:${typeOf(r.type).color}">${typeOf(r.type).label}</span><strong>${capitalize(period(r))}</strong><span>${daysOf(r)}, ${relativeDay(r.start_date)}</span></p>
    ${r.comment && html`<blockquote>${r.comment}</blockquote>`}
    ${r.warnings.map((w) => alertBox('warning', html`<p>${w}</p>`))}
    ${teamAlert(r.team, r.teammates)}
    ${r.others.length > 0 && html`<p class="request-others">${icon('users')}<span>Déjà ${r.others.length > 1 ? 'absents' : 'absent'} pendant cette période : ${people(r.others)}.</span></p>`}
    ${mine
      ? html`<p class="muted small">C'est votre demande : un autre administrateur doit y répondre.</p>`
      : html`<footer><button type="button" class="btn btn-ok" data-decide="approved">${icon('check')}Accepter</button><button type="button" class="btn btn-ghost" data-decide="refused">Refuser</button></footer>`}
  </article>`;
}

/** Branche les boutons Accepter / Refuser d'une liste de demandes. */
export function bindDecisions(root, onChange) {
  on(root, 'click', '[data-decide]', async (e, button) => {
    const card = button.closest('[data-id]');
    const decision = button.dataset.decide;
    let comment = '';
    if (decision === 'refused') {
      const answer = await askConfirm({
        title: `Refuser la demande de ${card.dataset.name} ?`,
        confirmLabel: 'Refuser la demande',
        danger: true,
        comment: { label: 'Motif du refus', placeholder: 'Il est transmis au salarié', required: 'Indiquez le motif : il est transmis au salarié.' },
      });
      if (!answer) return;
      comment = answer.comment;
    }
    await busy(button, async () => {
      const r = await api.post(`/admin/requests/${card.dataset.id}/decide`, { decision, comment });
      toast(decision === 'approved' ? `Demande de ${card.dataset.name} acceptée.` : `Demande de ${card.dataset.name} refusée.`);
      if (r.warning) toast(r.warning, 'info');
      await onChange();
    }, {
      onError: async (err) => {
        toast(err.message, 'error');
        // Déjà traitée par l'autre valideur : on remet la liste à jour
        if (err.status === 409) await onChange();
      },
    });
  });
}
