// Construction de l'affichage : tout ce qui est inséré dans une page est échappé d'office.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

class SafeHtml {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

function render(v) {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (Array.isArray(v)) return v.map(render).join('');
  if (v instanceof SafeHtml) return v.value;
  return String(v).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** Gabarit HTML : html`<b>${texte}</b>` ; les valeurs sont échappées, sauf les fragments html`…` imbriqués. */
export function html(strings, ...values) {
  return new SafeHtml(strings.reduce((out, s, i) => out + s + (i < values.length ? render(values[i]) : ''), ''));
}

/** Fragment déjà sûr (icônes du code source). Ne jamais y passer une donnée saisie. */
export const raw = (value) => new SafeHtml(value);

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Remplace le contenu d'un élément. */
export function mount(el, content) {
  el.innerHTML = render(content);
  return el;
}

/** Écoute un évènement sur tous les éléments qui correspondent, présents ou à venir. */
export function on(root, type, selector, handler) {
  root.addEventListener(type, (e) => {
    const target = e.target.closest?.(selector);
    if (target && root.contains(target)) handler(e, target);
  });
}

export const formValues = (form) => Object.fromEntries(new FormData(form).entries());

export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
