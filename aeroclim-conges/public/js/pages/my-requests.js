// Mes demandes : en cours et à venir d'abord, puis l'historique par année.

import { html, mount, on } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { ago, capitalize, dateOfStamp, period, today } from '../core/format.js';
import { typeOf } from '../core/state.js';
import { askConfirm, busy, toast } from '../core/ui.js';
import { clearCalendarCache } from '../parts/calendar.js';
import { daysOf, emptyState, statusTag } from '../parts/bits.js';

export const title = 'Mes demandes';
export const live = true;

/** Où en est la demande, en une phrase. */
function progress(r) {
  if (r.status === 'pending') return html`Envoyée ${ago(r.created_at)}. En attente de ${r.validator_name || 'réponse'}${r.backup_validator_name && `, ou de ${r.backup_validator_name}`}.`;
  const when = r.decided_at ? ` le ${dateOfStamp(r.decided_at)}` : '';
  if (r.status === 'approved') return r.created_by && r.created_by !== r.user_id ? html`Enregistrée par ${r.decided_by_name}${when}.` : html`Acceptée par ${r.decided_by_name || 'l’administration'}${when}.`;
  if (r.status === 'refused') return html`Refusée par ${r.decided_by_name || 'l’administration'}${when}.`;
  return r.decided_by_name && r.decided_by !== r.user_id && r.admin_comment ? html`Annulée par ${r.decided_by_name}${when}.` : 'Annulée.';
}

function card(r) {
  const canCancel = r.status === 'pending' || (r.status === 'approved' && r.start_date > today());
  return html`<li class="mine" data-id="${r.id}" style="--c:${typeOf(r.type).color}">
    <div class="mine-main"><h3>${typeOf(r.type).label}</h3><p class="mine-period">${capitalize(period(r))}</p><p class="muted small">${progress(r)}</p>
      ${r.comment && html`<p class="small">Votre commentaire : « ${r.comment} »</p>`}
      ${r.admin_comment && html`<p class="small mine-answer">${icon('info')}<span>${r.status === 'refused' ? 'Motif' : 'Réponse'} : « ${r.admin_comment} »</span></p>`}</div>
    <div class="mine-side">${statusTag(r.status)}<p>${daysOf(r)}</p>${canCancel && html`<button type="button" class="btn btn-ghost btn-sm" data-cancel>Annuler</button>`}</div>
  </li>`;
}

export async function render(root) {
  let rows = [];

  async function draw() {
    rows = await api.get('/requests/mine');
    const t = today();
    const active = rows.filter((r) => ['pending', 'approved'].includes(r.status) && r.end_date >= t).sort((a, b) => a.start_date.localeCompare(b.start_date));
    const byYear = {};
    for (const r of rows) if (!active.includes(r)) (byYear[r.start_date.slice(0, 4)] ||= []).push(r);
    const years = Object.keys(byYear).sort((a, b) => b - a);
    mount(
      root,
      html`<header class="page-head"><h1>Mes demandes</h1><a class="btn btn-primary" href="#/nouvelle-demande">${icon('add')}Nouvelle demande</a></header>
        <section class="section" aria-labelledby="active-title"><h2 id="active-title">En cours et à venir</h2>
          ${active.length ? html`<ul class="mine-list">${active.map(card)}</ul>` : html`<div class="card">${emptyState('Aucune demande en cours', rows.length ? 'Vos demandes passées sont plus bas.' : 'Vos demandes et leurs réponses apparaîtront ici.')}</div>`}</section>
        ${years.map((y, i) => html`<details class="section history" ${i === 0 && html`open`}><summary><h2>${y}</h2><span class="muted small">${byYear[y].length} ${byYear[y].length > 1 ? 'demandes' : 'demande'}</span></summary><ul class="mine-list">${byYear[y].map(card)}</ul></details>`)}`
    );
  }

  await draw();
  on(root, 'click', '[data-cancel]', async (e, button) => {
    const r = rows.find((x) => x.id === Number(button.closest('[data-id]').dataset.id));
    const answer = await askConfirm({
      title: 'Annuler cette demande ?',
      body: html`<p>${typeOf(r.type).label}, ${period(r)}. ${r.status === 'approved' && 'Elle est déjà acceptée. '}Les valideurs seront prévenus.</p>`,
      confirmLabel: 'Annuler la demande',
      danger: true,
    });
    if (!answer) return;
    await busy(button, async () => {
      await api.post(`/requests/${r.id}/cancel`);
      clearCalendarCache();
      toast('Demande annulée.');
      await draw();
    });
  });
}
