// Nouvelle demande d'absence.

import { $, html, mount } from '../core/dom.js';
import { mountAbsenceForm } from '../parts/absence-form.js';
import { toast } from '../core/ui.js';

export const title = 'Nouvelle demande';

export async function render(root) {
  mount(root, html`<header class="page-head"><h1>Nouvelle demande</h1></header><div id="form"></div>`);
  await mountAbsenceForm($('#form', root), {
    mode: 'self',
    onDone() {
      toast('Demande envoyée. Les valideurs sont prévenus.');
      location.hash = '#/mes-demandes';
    },
  });
}
