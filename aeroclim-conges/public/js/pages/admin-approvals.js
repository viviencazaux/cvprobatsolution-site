// Validation des demandes et historique.

import { $, html, mount, on } from '../core/dom.js';
import { api, download, refreshSession } from '../core/api.js';
import { icon } from '../core/icons.js';
import { capitalize, dateOfStamp, period, plural, today } from '../core/format.js';
import { fullName, me, state, typeOf } from '../core/state.js';
import { askConfirm, busy, openDialog, toast, yearOptions } from '../core/ui.js';
import { bindDecisions, pendingCard } from '../parts/pending.js';
import { openAbsenceDialog } from '../parts/absence-dialog.js';
import { daysOf, emptyState, STATUS, statusTag, typeTag } from '../parts/bits.js';
import { updateShell } from '../parts/shell.js';

export let title = 'À valider';
export const live = true;
const PAGE = 50;

export async function render(root) {
  const filter = state.historyFilter;
  const thisYear = Number(today().slice(0, 4));
  let pending = [];
  let history = [];
  let shown = PAGE;
  const watching = !me().can_validate; // a accès aux demandes, sans être un des valideurs
  title = watching ? 'Demandes' : 'À valider';
  const [employees, { validators }] = await Promise.all([api.get('/admin/users'), watching ? api.get('/validators') : { validators: [] }]);

  mount(
    root,
    html`<header class="page-head"><h1>${title}</h1><div class="actions"><button type="button" class="btn btn-ghost" id="direct">${icon('company')}Saisir une absence</button></div></header>
      ${validators.length > 0 && html`<p class="muted">Les demandes sont adressées à ${validators.map((v) => v.name).join(' et ')}. Vous pouvez y répondre à leur place en cas de besoin.</p>`}
      <section id="pending" aria-label="Demandes en attente"></section>
      <section class="card" aria-labelledby="history-title"><header class="card-head"><h2 id="history-title">Toutes les demandes</h2></header>
        <form class="toolbar" id="filters">
          <select name="status" aria-label="Statut"><option value="">Tous les statuts</option>${Object.entries(STATUS).map(([k, s]) => html`<option value="${k}" ${filter.status === k && html`selected`}>${s.label}</option>`)}</select>
          <select name="user_id" aria-label="Salarié"><option value="">Tous les salariés</option>${employees.filter((u) => u.on_planning || String(filter.user_id) === String(u.id)).map((u) => html`<option value="${u.id}" ${String(filter.user_id) === String(u.id) && html`selected`}>${u.last_name} ${u.first_name}</option>`)}</select>
          <select name="year" aria-label="Année"><option value="">Toutes les années</option>${yearOptions(Number(filter.year), thisYear)}</select>
          <span class="spacer"></span><button type="button" class="btn btn-ghost btn-sm" id="export">${icon('download')}Exporter en Excel</button>
        </form><div id="history"></div></section>`
  );

  function drawPending() {
    mount(
      $('#pending', root),
      pending.length ? html`<div class="pending-list">${pending.map(pendingCard)}</div>` : html`<div class="card">${emptyState('Tout est à jour', "Aucune demande n'attend de réponse.")}</div>`
    );
  }
  function drawHistory() {
    const box = $('#history', root);
    if (!history.length) return mount(box, html`<p class="muted">Aucune demande ne correspond à ces filtres.</p>`);
    mount(
      box,
      html`<table class="table stackable"><thead><tr><th>Salarié</th><th>Absence</th><th>Période</th><th class="num">Durée</th><th>Statut</th><th>Commentaires</th><th></th></tr></thead><tbody>${history.slice(0, shown).map(
        (r) => html`<tr data-id="${r.id}"><td class="strong">${r.last_name} ${r.first_name}</td><td>${typeTag(r.type)}</td><td>${capitalize(period(r))}</td><td class="num">${daysOf(r)}</td>
          <td>${statusTag(r.status)}${r.decided_by_name && html`<small class="muted block-sm">${r.decided_by_name}${r.decided_at && `, ${dateOfStamp(r.decided_at)}`}</small>`}</td>
          <td class="small">${r.comment && html`<p>${r.comment}</p>`}${r.admin_comment && html`<p class="muted">Réponse : ${r.admin_comment}</p>`}</td>
          <td class="end">${canCancel(r) && html`<button type="button" class="btn btn-ghost btn-sm" data-cancel>Annuler</button>`}</td></tr>`
      )}</tbody></table>${history.length > shown && html`<p class="more"><button type="button" class="btn btn-ghost" id="more">Afficher la suite (${history.length - shown})</button></p>`}`
    );
  }
  /** Absences acceptées enregistrées en une fois avec celle-ci. */
  const groupOf = (r) => (r.batch_id ? history.filter((x) => x.batch_id === r.batch_id && x.status === 'approved') : []);
  // On n'annule pas seul sa propre absence, sauf avec celle de tout un groupe
  const canCancel = (r) => r.status === 'approved' && (r.user_id !== me().id || groupOf(r).length > 1);
  const query = () => new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString();
  async function loadPending() {
    pending = await api.get('/admin/requests/pending');
    drawPending();
  }
  async function loadHistory() {
    history = await api.get(`/admin/requests?${query()}`);
    drawHistory();
  }
  const reload = () => Promise.all([loadPending(), loadHistory(), refreshSession().then(() => updateShell('#/admin/demandes'))]);

  await Promise.all([loadPending(), loadHistory()]);
  bindDecisions($('#pending', root), reload);
  $('#direct', root).addEventListener('click', () => openAbsenceDialog({ employees, onDone: reload }));
  $('#filters', root).addEventListener('change', (e) => {
    filter[e.target.name] = e.target.value;
    shown = PAGE;
    loadHistory().catch((err) => toast(err.message, 'error'));
  });
  $('#export', root).addEventListener('click', () => download(`/admin/requests/export.xlsx?${new URLSearchParams({ ...(filter.user_id && { user_id: filter.user_id }), ...(filter.status && { status: filter.status }), year: filter.year || String(thisYear) })}`));
  on(root, 'click', '#more', () => {
    shown += PAGE;
    drawHistory();
  });

  on(root, 'click', '[data-cancel]', async (e, button) => {
    const r = history.find((x) => x.id === Number(button.closest('[data-id]').dataset.id));
    const group = groupOf(r);
    const what = html`<p>${typeOf(r.type).label}, ${period(r)}.</p>`;
    if (group.length > 1) {
      const d = openDialog({
        title: 'Annuler cette absence ?',
        body: html`${what}<p>Elle a été enregistrée en une fois pour plusieurs personnes.</p>`,
        foot: html`<button type="button" class="btn btn-ghost" data-close>Retour</button>${r.user_id !== me().id && html`<button type="button" class="btn btn-ghost" id="only-one">Seulement pour ${fullName(r)}</button>`}<button type="button" class="btn btn-danger" id="for-all">Pour tout le monde</button>`,
      });
      $('#only-one', d)?.addEventListener('click', (ev) => busy(ev.currentTarget, async () => {
        await api.post(`/admin/requests/${r.id}/decide`, { decision: 'cancelled' });
        d.close();
        toast(`Absence de ${fullName(r)} annulée.`);
        await reload();
      }));
      $('#for-all', d).addEventListener('click', (ev) => busy(ev.currentTarget, async () => {
        const result = await api.post(`/admin/batches/${r.batch_id}/cancel`);
        d.close();
        toast(`Absence annulée pour ${result.cancelled} ${plural(result.cancelled, 'personne')}.`);
        if (result.ownKept) toast("Votre propre absence a déjà commencé : un autre administrateur doit l'annuler.", 'info');
        if (result.warning) toast(result.warning, 'info');
        await reload();
      }));
      return;
    }
    const answer = await askConfirm({
      title: `Annuler l'absence de ${fullName(r)} ?`,
      body: what,
      confirmLabel: "Annuler l'absence",
      danger: true,
      comment: { label: 'Un mot pour le salarié (facultatif)' },
    });
    if (!answer) return;
    await busy(button, async () => {
      const result = await api.post(`/admin/requests/${r.id}/decide`, { decision: 'cancelled', comment: answer.comment });
      toast(`Absence de ${fullName(r)} annulée.`);
      if (result.warning) toast(result.warning, 'info');
      await reload();
    });
  });
}
