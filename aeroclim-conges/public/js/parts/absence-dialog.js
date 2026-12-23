// Saisie directe d'une absence par un administrateur, pour une ou plusieurs personnes.

import { $, html } from '../core/dom.js';
import { plural } from '../core/format.js';
import { openDialog, toast } from '../core/ui.js';
import { mountAbsenceForm } from './absence-form.js';

export function openAbsenceDialog({ employees, selected = [], onDone }) {
  const d = openDialog({ title: 'Saisir une absence', kind: 'modal', wide: true, body: html`<div id="absence-form"></div>` });
  mountAbsenceForm($('#absence-form', d), {
    mode: 'admin',
    employees: employees.filter((u) => u.active && (u.on_planning || selected.includes(u.id))),
    selected,
    async onDone(result) {
      d.close();
      const n = result.created.length;
      if (n) toast(n === 1 ? `Absence enregistrée pour ${result.created[0].name}.` : `Absence enregistrée pour ${n} personnes.`);
      if (result.own) toast(`Votre propre absence est envoyée à ${result.own.validator} pour validation.`, 'info');
      if (result.warning) toast(result.warning, 'info');
      if (result.skipped.length) {
        openDialog({
          title: `${result.skipped.length} ${plural(result.skipped.length, 'personne laissée', 'personnes laissées')} de côté`,
          body: html`<p>${n ? "L'absence est enregistrée pour les autres." : "Aucune absence n'a été enregistrée."}</p>
            <ul class="plain">${result.skipped.map((s) => html`<li><strong>${s.name}</strong><br><span class="muted small">${s.reason.replace('Cette période recouvre une demande déjà enregistrée : ', 'Déjà une demande sur la période : ')}</span></li>`)}</ul>`,
          foot: html`<button type="button" class="btn btn-primary" data-close>Compris</button>`,
        });
      }
      await onDone?.(result);
    },
  });
  return d;
}

