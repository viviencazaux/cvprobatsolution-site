// Saisie mensuelle de paie : un tableau, enregistré automatiquement, qui tient dans la largeur de l'écran.

import { $, $$, html, mount, on } from '../core/dom.js';
import { api, download } from '../core/api.js';
import { icon } from '../core/icons.js';
import { addMonths, capitalize, dateOfStamp, dateShort, num, plural, today } from '../core/format.js';
import { state } from '../core/state.js';
import { alertBox, askConfirm, busy, toast } from '../core/ui.js';

export const title = 'Saisie de paie';

const COLUMNS = [
  { key: 'meals', label: 'Paniers repas', short: 'Repas', group: 'repas' },
  { key: 'abs_cp', label: 'Congés payés', short: 'CP', group: 'abs' },
  { key: 'abs_rtt', label: 'RTT', short: 'RTT', group: 'abs' },
  { key: 'abs_maladie', label: 'Arrêt maladie', short: 'Maladie', group: 'abs' },
  { key: 'abs_familial', label: 'Événement familial', short: 'Familial', group: 'abs' },
  { key: 'abs_sans_solde', label: 'Congé sans solde', short: 'Sans solde', group: 'abs' },
  { key: 'abs_autre', label: 'Absence exceptionnelle', short: 'Except.', group: 'abs' },
  { key: 'absence_details', label: 'Détail des absences', short: 'Détail', group: 'abs', text: 1000, wide: true },
  { key: 'overtime_25', label: 'Heures supplémentaires à 25 %', short: '25 %', group: 'hs' },
  { key: 'overtime_50', label: 'Heures supplémentaires à 50 %', short: '50 %', group: 'hs' },
  { key: 'bonus_amount', label: 'Primes en euros', short: 'Montant €', group: 'prime', money: true },
  { key: 'bonus_label', label: 'Motif de la prime', short: 'Motif', group: 'prime', text: 200 },
  { key: 'travel_days', label: 'Jours de grand déplacement', short: 'Grands dépl.', group: 'dep' },
  { key: 'trip_count', label: "Nombre d'indemnités de trajet", short: 'Trajets', group: 'dep' },
  { key: 'advance', label: 'Acompte versé en euros', short: 'Montant €', group: 'acompte', money: true },
  { key: 'comment', label: 'Observations', short: 'Observations', group: 'obs', text: 500, wide: true },
];
const GROUPS = { repas: '', abs: '', hs: 'Heures sup.', prime: 'Primes', dep: 'Déplacements', acompte: 'Acompte', obs: '' };

const parse = (s) => (s.trim() === '' ? 0 : Number(s.replace(/\s/g, '').replace(',', '.')));
const show = (n) => num(n || 0);

export async function render(root) {
  state.payrollMonth ||= today().slice(0, 7);
  let data;
  let columns;
  const dirty = new Map(); // salarié → cases modifiées, pas encore enregistrées
  let timer = null;
  let running = Promise.resolve();
  let lastSaved = null;
  let failed = '';

  const rowOf = (el) => el.closest('tr[data-id]');
  const closed = () => data.status === 'closed';
  const leaving = (u) => u.departure_date && u.departure_date <= data.to && `Quitte l'entreprise le ${dateShort(u.departure_date)}`;

  // ---------- Affichage ----------
  function draw() {
    columns = COLUMNS.filter((c) => !c.key.startsWith('abs_') || data.absenceColumns.includes(c.key.slice(4)));
    const cpHint = data.cpUnit === 'ouvrables' ? 'jours ouvrables' : 'jours ouvrés';
    const labels = { ...GROUPS, abs: `Absences du mois, en jours (CP en ${cpHint})` };
    const groups = Object.entries(labels).map(([g, label]) => ({ g, label, n: columns.filter((c) => c.group === g).length }));
    const outdated = data.rows.filter((r) => r.differs).length;
    const input = (r, c) => {
      const v = r.entry[c.key];
      return html`<td class="g-${c.group} ${c.text && 'is-text'}"><input ${c.text ? html`type="text" maxlength="${c.text}" title="${v || ''}"` : html`type="text" inputmode="decimal" class="n ${Number(v) > 0 && 'has'}"`} data-f="${c.key}" value="${c.text ? v || '' : show(v)}" aria-label="${c.label}, ${r.user.first_name} ${r.user.last_name}" autocomplete="off" ${closed() && html`disabled`}></td>`;
    };
    mount(
      root,
      html`<header class="page-head"><div><h1>Saisie de paie</h1></div><div class="actions">
          <button type="button" class="btn btn-ghost" id="export">${icon('download')}Télécharger l'Excel</button>
          ${closed() ? html`<button type="button" class="btn btn-ghost" id="reopen">${icon('unlock')}Rouvrir le mois</button>` : html`<button type="button" class="btn btn-primary" id="close">${icon('lock')}Clôturer le mois</button>`}</div></header>
        <section class="card payroll">
          <div class="toolbar"><div class="stepper"><button type="button" class="btn-icon" data-step="-1" aria-label="Mois précédent">${icon('left')}</button><h2 aria-live="polite">${capitalize(data.label)}</h2><button type="button" class="btn-icon" data-step="1" aria-label="Mois suivant">${icon('right')}</button></div>
            ${closed() ? html`<span class="tag tag-approved">${icon('lock')}Clôturé par ${data.closed_by || '?'} le ${dateOfStamp(data.closed_at)}</span>` : html`<span class="tag tag-pending">${icon('edit')}Saisie en cours</span><span class="save-state" id="save-state" aria-live="polite"></span>`}
            <span class="spacer"></span><span class="muted small">${data.workingDays} jours ouvrés dans le mois</span></div>
          ${closed()
            ? outdated > 0
              ? alertBox('warning', html`<p><strong>Des congés ont changé depuis la clôture (${outdated} ${plural(outdated, 'ligne')}).</strong> Pour en tenir compte, rouvrez le mois et reprenez les congés acceptés.</p>`)
              : alertBox('ok', html`<p>La saisie est figée. Téléchargez l'Excel pour l'envoyer en paie ; pour corriger, rouvrez le mois.</p>`)
            : html`<p class="muted small payroll-help">Les repas et les absences viennent des congés acceptés. <span class="proposed">En gris</span> : valeurs proposées, pas encore modifiées. Tout ce que vous saisissez est enregistré automatiquement.</p>`}
          ${!closed() && outdated > 0 && alertBox('warning', html`<p><strong>${outdated} ${plural(outdated, 'ligne ne correspond', 'lignes ne correspondent')} plus aux congés acceptés</strong> depuis la saisie. <button type="button" class="btn btn-ghost btn-sm" id="sync">Reprendre les congés acceptés</button></p>`)}
          <div class="pay-scroll"><table class="pay">
            <colgroup><col class="c-name">${columns.map((c) => html`<col class="${c.text ? (c.wide ? 'c-wide' : 'c-text') : c.money ? 'c-money' : 'c-num'}">`)}</colgroup>
            <thead><tr class="pay-groups"><th></th>${groups.filter((x) => x.n).map((x) => html`<th colspan="${x.n}" class="g-${x.g}">${x.label}</th>`)}</tr>
              <tr><th scope="col">Salarié</th>${columns.map((c) => html`<th scope="col" class="g-${c.group}" title="${c.label}${c.key === 'abs_cp' ? ` (${cpHint})` : ''}">${c.short}</th>`)}</tr></thead>
            <tbody>${data.rows.map((r) => html`<tr data-id="${r.user.id}" class="${!r.saved && 'is-proposed'}"><th scope="row"><strong>${r.user.last_name}</strong> ${r.user.first_name}${leaving(r.user) && html` <span class="leaves" title="${leaving(r.user)}">sortie</span>`}${r.differs && (closed() ? html` <span class="differs" title="Les congés acceptés ont changé depuis la clôture">${icon('warning')}</span>` : html` <button type="button" class="btn-icon differs" data-sync title="Les congés acceptés ont changé : cliquer pour les reprendre" aria-label="Reprendre les congés acceptés">${icon('refresh')}</button>`)}</th>${columns.map((c) => input(r, c))}</tr>`)}</tbody>
            <tfoot><tr><th scope="row">Total</th>${columns.map((c) => html`<td data-total="${c.key}"></td>`)}</tr></tfoot>
          </table></div>
        </section>`
    );
    drawTotals();
    drawState();
  }
  function drawTotals() {
    for (const c of columns) {
      if (c.text) continue;
      const sum = $$(`[data-f="${c.key}"]`, root).reduce((s, i) => s + (parse(i.value) || 0), 0);
      $(`[data-total="${c.key}"]`, root).textContent = num(sum);
    }
  }
  function drawState() {
    const el = $('#save-state', root);
    if (!el) return;
    el.className = `save-state ${failed && 'bad'}`;
    if (failed) mount(el, html`${icon('warning')}Pas enregistré : ${failed}`);
    else if (dirty.size) mount(el, html`<span class="spinner"></span>Enregistrement…`);
    else mount(el, lastSaved ? html`${icon('check')}Enregistré à ${lastSaved}` : '');
  }

  // ---------- Enregistrement automatique ----------
  // Seules les cases modifiées partent : quelqu'un d'autre peut remplir les autres en même temps.
  const line = (id) => $(`tr[data-id="${id}"]`, root);
  const cell = (id, field) => $(`[data-f="${field}"]`, line(id));
  function mark(id, field) {
    if (!dirty.has(id)) dirty.set(id, new Set());
    dirty.get(id).add(field);
  }
  /** Affiche les lignes telles qu'enregistrées, sans toucher à ce qui est en cours de saisie. */
  function showSaved(entries) {
    for (const entry of entries) {
      const row = data.rows.find((r) => r.user.id === entry.user_id);
      const tr = line(entry.user_id);
      if (!row || !tr) continue;
      Object.assign(row, { entry, saved: true });
      tr.classList.remove('is-proposed');
      for (const c of columns) {
        const input = cell(entry.user_id, c.key);
        if (dirty.get(entry.user_id)?.has(c.key) || input === document.activeElement) continue;
        input.value = c.text ? entry[c.key] || '' : show(entry[c.key]);
        if (c.text) input.title = input.value;
        else input.classList.toggle('has', Number(entry[c.key]) > 0);
      }
    }
    drawTotals();
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch(() => {}), ms);
  }
  /** Enregistre toutes les lignes modifiées. Échoue si l'une d'elles n'a pas pu l'être. */
  function flush() {
    clearTimeout(timer);
    running = running.catch(() => {}).then(async () => {
      if (!dirty.size) return;
      const sending = [...dirty].map(([id, fields]) => ({ id, fields: [...fields] }));
      if (sending.some(({ id }) => $('.is-invalid', line(id)))) {
        failed = 'corrigez la case en rouge.';
        drawState();
        throw new Error('Une case contient une valeur incorrecte (en rouge).');
      }
      dirty.clear();
      drawStateSoon();
      try {
        const { entries } = await api.put(`/admin/payroll/${data.month}`, {
          entries: sending.map(({ id, fields }) => ({ user_id: id, ...Object.fromEntries(fields.map((f) => [f, cell(id, f).value])) })),
        });
        failed = '';
        lastSaved = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        showSaved(entries);
      } catch (err) {
        sending.forEach(({ id, fields }) => fields.forEach((f) => mark(id, f)));
        failed = err.message;
        if (err.status === 0) schedule(6000);
        throw err;
      } finally {
        drawState();
      }
    });
    return running;
  }
  function drawStateSoon() {
    const el = $('#save-state', root);
    if (el) mount(el, html`<span class="spinner"></span>Enregistrement…`);
  }

  function touched(input) {
    const tr = rowOf(input);
    if (input.classList.contains('n')) {
      const v = parse(input.value);
      const ok = Number.isFinite(v) && v >= 0;
      input.classList.toggle('is-invalid', !ok);
      input.classList.toggle('has', ok && v > 0);
      drawTotals();
    } else input.title = input.value;
    mark(Number(tr.dataset.id), input.dataset.f);
    failed = '';
    drawState();
    schedule(900);
  }

  // ---------- Chargement ----------
  async function load() {
    data = await api.get(`/admin/payroll/${state.payrollMonth}`);
    lastSaved = null;
    failed = '';
    dirty.clear();
    draw();
  }
  await load();

  root.addEventListener('input', (e) => e.target.dataset.f && touched(e.target));
  // Sélectionne la valeur à l'arrivée dans une case, pour l'écraser directement
  on(root, 'focusin', '.pay input', (e, input) => input.select());
  on(root, 'focusout', '.pay .n', (e, input) => {
    if (!input.classList.contains('is-invalid')) input.value = show(parse(input.value));
  });
  // Entrée et flèches : même colonne, ligne suivante ou précédente
  on(root, 'keydown', '.pay input', (e, input) => {
    const step = { Enter: e.shiftKey ? -1 : 1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const column = $$(`[data-f="${input.dataset.f}"]`, root);
    column[column.indexOf(input) + step]?.focus();
  });

  // ---------- Reprise des congés acceptés ----------
  function sync(tr) {
    const r = data.rows.find((x) => x.user.id === Number(tr.dataset.id));
    for (const c of columns.filter((x) => x.group === 'abs')) {
      const input = $(`[data-f="${c.key}"]`, tr);
      input.value = c.text ? r.computed.details : show(r.computed.byType[c.key.slice(4)]);
      if (c.text) input.title = input.value;
      else input.classList.toggle('has', parse(input.value) > 0);
      mark(r.user.id, c.key);
    }
    r.differs = false;
    $('[data-sync]', tr)?.remove();
  }
  async function afterSync() {
    drawTotals();
    try {
      await flush();
      toast('Absences reprises. Vérifiez les paniers repas de ces lignes.');
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  on(root, 'click', '[data-sync]', (e, b) => {
    sync(rowOf(b));
    afterSync();
  });
  on(root, 'click', '#sync', (e, b) => {
    data.rows.filter((r) => r.differs).forEach((r) => sync(line(r.user.id)));
    b.closest('.note').remove();
    afterSync();
  });

  // ---------- Mois, clôture, export ----------
  on(root, 'click', '[data-step]', (e, b) =>
    busy(b, async () => {
      await flush();
      const step = b.dataset.step;
      state.payrollMonth = addMonths(state.payrollMonth, Number(step));
      await load();
      $(`[data-step="${step}"]`, root).focus();
    })
  );
  on(root, 'click', '#close', async (e, b) => {
    try {
      await flush();
    } catch (err) {
      return toast(err.message, 'error');
    }
    const untouched = $$('tr.is-proposed', root).length;
    const ok = await askConfirm({
      title: `Clôturer la paie de ${data.label} ?`,
      body: html`<p>La saisie sera figée, et les autres personnes qui valident les congés seront prévenues que l'Excel est prêt. Vous pourrez rouvrir le mois si besoin.</p>${untouched > 0 && html`<p class="muted">${untouched} ${plural(untouched, 'ligne n’a pas été modifiée : ses valeurs proposées seront gardées', 'lignes n’ont pas été modifiées : leurs valeurs proposées seront gardées')} telles quelles.</p>`}`,
      confirmLabel: 'Clôturer le mois',
    });
    if (!ok) return;
    await busy(b, async () => {
      data = await api.post(`/admin/payroll/${data.month}/close`);
      draw();
      toast(`Paie de ${data.label} clôturée. L'Excel est prêt.`);
    });
  });
  on(root, 'click', '#reopen', async (e, b) => {
    const ok = await askConfirm({ title: `Rouvrir la paie de ${data.label} ?`, body: html`<p>La saisie redeviendra modifiable. Pensez à la clôturer de nouveau, puis à renvoyer l'Excel.</p>`, confirmLabel: 'Rouvrir le mois' });
    if (!ok) return;
    await busy(b, async () => {
      data = await api.post(`/admin/payroll/${data.month}/reopen`);
      draw();
    });
  });
  on(root, 'click', '#export', (e, b) =>
    busy(b, async () => {
      await flush();
      download(`/admin/payroll/${data.month}/export.xlsx`);
    })
  );

  const warn = (e) => {
    if (dirty.size) e.preventDefault();
  };
  window.addEventListener('beforeunload', warn);
  // En quittant la page, on termine d'abord l'enregistrement
  return async () => {
    window.removeEventListener('beforeunload', warn);
    await flush().catch((err) => toast(`Dernières saisies de paie non enregistrées : ${err.message}`, 'error'));
    clearTimeout(timer);
  };
}
