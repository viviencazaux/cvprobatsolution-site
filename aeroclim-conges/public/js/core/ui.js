// Éléments d'interface communs : messages, fenêtres, confirmations, menus, boutons occupés.

import { $, $$, html, mount } from './dom.js';
import { icon } from './icons.js';

/** Message bref en bas de l'écran. */
export function toast(message, kind = 'ok') {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  mount(el, html`${icon(kind === 'error' ? 'warning' : kind === 'info' ? 'info' : 'ok')}<span>${message}</span>`);
  host.append(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 250);
  }, kind === 'error' ? 7000 : 4200);
}

export const alertBox = (kind, content) =>
  html`<div class="note note-${kind}" ${kind === 'error' ? html`role="alert"` : ''}>${icon({ error: 'warning', warning: 'warning', ok: 'ok' }[kind] || 'info')}<div>${content}</div></div>`;

/** Fenêtre au premier plan. Renvoie l'élément <dialog> ; elle se retire de la page en se fermant. */
export function openDialog({ title, body, foot = '', kind = 'modal', wide = false }) {
  const d = document.createElement('dialog');
  d.className = `dialog dialog-${kind} ${wide ? 'dialog-wide' : ''}`;
  d.setAttribute('aria-labelledby', 'dialog-title');
  mount(
    d,
    html`<div class="dialog-box">
      <header class="dialog-head"><h2 id="dialog-title">${title}</h2><button type="button" class="btn-icon" data-close aria-label="Fermer">${icon('close')}</button></header>
      <div class="dialog-body">${body}</div>
      ${foot && html`<footer class="dialog-foot">${foot}</footer>`}
    </div>`
  );
  document.body.append(d);
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('[data-close]')) d.close();
  });
  d.addEventListener('close', () => d.remove());
  d.showModal();
  // Place le curseur dans le premier champ plutôt que sur la croix (sauf dans un volet, qui se lit d'abord)
  if (kind === 'drawer') return d;
  const first = $('[autofocus], .dialog-body input:not([type=hidden]):not([type=checkbox]), .dialog-body select, .dialog-body textarea, .dialog-foot .btn-primary', d);
  if (first && !matchMedia('(pointer: coarse)').matches) first.focus();
  return d;
}

/** Demande une confirmation, avec un commentaire facultatif ou obligatoire. Renvoie null si on renonce. */
export function askConfirm({ title, body, confirmLabel, danger = false, comment = null }) {
  return new Promise((resolve) => {
    let result = null;
    const d = openDialog({
      title,
      body: html`<form id="ask-form" novalidate>
        <div class="stack">${body && html`<div>${body}</div>`}
        ${comment &&
        html`<div class="field"><label for="ask-comment">${comment.label}</label>
          <textarea id="ask-comment" name="comment" maxlength="500" rows="3" placeholder="${comment.placeholder || ''}" autofocus></textarea>
          <p class="field-error" id="ask-error" hidden></p></div>`}</div>
      </form>`,
      foot: html`<button type="button" class="btn btn-ghost" data-close>${comment || danger ? 'Retour' : 'Annuler'}</button>
        <button type="submit" form="ask-form" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${confirmLabel}</button>`,
    });
    $('#ask-form', d).addEventListener('submit', (e) => {
      e.preventDefault();
      const value = $('#ask-comment', d)?.value.trim() || '';
      if (comment?.required && !value) {
        const box = $('#ask-error', d);
        box.textContent = comment.required;
        box.hidden = false;
        $('#ask-comment', d).focus();
        return;
      }
      result = { comment: value };
      d.close();
    });
    d.addEventListener('close', () => resolve(result));
  });
}

/** Désactive un bouton pendant une opération et affiche l'erreur éventuelle. */
export async function busy(button, task, { onError } = {}) {
  if (button) {
    button.disabled = true;
    button.classList.add('is-busy');
  }
  try {
    return await task();
  } catch (err) {
    if (onError) onError(err);
    else toast(err.message, 'error');
    return undefined;
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove('is-busy');
    }
  }
}

/** Petit panneau rattaché à un bouton (notifications, menu du compte). */
let openPopover = null;
export function closePopover() {
  openPopover?.close();
}
export function popover(anchor, content, { cls = '' } = {}) {
  if (openPopover?.anchor === anchor) return closePopover();
  closePopover();
  const el = document.createElement('div');
  el.className = `popover ${cls}`;
  mount(el, content);
  document.body.append(el);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const right = r.right + 10 + w < innerWidth;
    const fromSide = Boolean(anchor.closest('.side'));
    el.style.left = `${Math.max(8, fromSide && right ? r.right + 10 : Math.min(r.right - w, innerWidth - w - 8))}px`;
    el.style.top = `${Math.max(8, fromSide ? Math.min(r.bottom - h, innerHeight - h - 8) : r.bottom + 8)}px`;
  };
  place();
  const outside = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) handle.close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      handle.close();
      anchor.focus();
    }
  };
  const handle = {
    anchor,
    el,
    close() {
      el.remove();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', handle.close);
      anchor.setAttribute('aria-expanded', 'false');
      openPopover = null;
    },
  };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', handle.close);
  anchor.setAttribute('aria-expanded', 'true');
  openPopover = handle;
  $('a, button', el)?.focus({ preventScroll: true });
  return el;
}

/** Bouton « œil » pour relire le mot de passe saisi. */
export function passwordField({ id, name, label, autocomplete, help = '' }) {
  return html`<div class="field"><label for="${id}">${label}</label>
    <div class="input-wrap"><input id="${id}" name="${name}" type="password" autocomplete="${autocomplete}" maxlength="200" required ${help && html`aria-describedby="${id}-help"`}>
    <button type="button" class="btn-icon" data-reveal="${id}" aria-label="Afficher le mot de passe">${icon('eye')}</button></div>
    ${help && html`<p class="field-help" id="${id}-help">${help}</p>`}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-reveal]');
  if (!b) return;
  const input = document.getElementById(b.dataset.reveal);
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  mount(b, icon(show ? 'eyeOff' : 'eye'));
  b.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
});

/** Case « Année » commune à plusieurs pages. */
export const yearOptions = (selected, current, { next = 1, past = 3 } = {}) => {
  const list = [];
  for (let y = current + next; y >= current - past; y--) list.push(y);
  return list.map((y) => html`<option value="${y}" ${y === selected && html`selected`}>${y}</option>`);
};

export { $, $$ };
