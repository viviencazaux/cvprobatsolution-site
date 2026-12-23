// Démarrage et navigation. Les adresses (#/mes-demandes, #/admin/demandes…) sont celles utilisées dans les e-mails.

import { $, html, mount } from './core/dom.js';
import { refreshSession } from './core/api.js';
import { state, me, isAdmin } from './core/state.js';
import { alertBox, closePopover, toast } from './core/ui.js';
import { renderShell, updateShell, removeShell } from './parts/shell.js';

const PAGES = {
  '#/': () => import('./pages/home.js'),
  '#/nouvelle-demande': () => import('./pages/new-request.js'),
  '#/mes-demandes': () => import('./pages/my-requests.js'),
  '#/planning': () => import('./pages/planning.js'),
  '#/profil': () => import('./pages/profile.js'),
  '#/admin/demandes': () => import('./pages/admin-approvals.js'),
  '#/admin/salaries': () => import('./pages/admin-employees.js'),
  '#/admin/paie': () => import('./pages/admin-payroll.js'),
  '#/admin/parametres': () => import('./pages/admin-settings.js'),
};
const PUBLIC_PAGES = ['#/mot-de-passe-oublie', '#/premiere-connexion', '#/mot-de-passe'];

const parseHash = () => {
  const [path, query] = (location.hash || '#/').split('?');
  return { path, query: new URLSearchParams(query || '') };
};

let leave = null; // fonction de sortie de la page affichée (enregistrements en cours…)
let visit = 0; // une navigation plus récente annule l'affichage de la précédente
let live = false; // la page affichée peut être rafraîchie toute seule quand une réponse arrive

async function navigate() {
  const current = ++visit;
  const { path, query } = parseHash();
  live = false;
  closePopover();
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  if (leave) {
    const fn = leave;
    leave = null;
    await fn();
  }

  if (PUBLIC_PAGES.includes(path) || !me() || me().must_change_password) {
    removeShell();
    const auth = await import('./pages/auth.js');
    if (current !== visit) return;
    if (PUBLIC_PAGES.includes(path)) return auth.renderPublic(path, query, start);
    return me() ? auth.renderFirstPassword(start) : auth.renderLogin(start);
  }

  if (!PAGES[path] || (path.startsWith('#/admin') && !isAdmin())) {
    history.replaceState(null, '', '#/');
    return navigate();
  }

  // La page est préparée à part, puis affichée d'un coup : pas d'écran blanc entre deux pages.
  const main = renderShell(path);
  const root = document.createElement('div');
  root.className = 'page';
  const loading = setTimeout(() => main.classList.add('is-loading'), 200);
  try {
    const [page] = await Promise.all([PAGES[path](), refreshSession().then(() => updateShell(path))]);
    if (current !== visit) return;
    if (!me()) return navigate();
    const cleanup = await page.render(root, { query });
    if (current !== visit) return typeof cleanup === 'function' && cleanup();
    leave = typeof cleanup === 'function' ? cleanup : null;
    live = page.live === true;
    document.title = `${page.title} – AEROCLIM Congés`;
  } catch (err) {
    if (current !== visit || err.status === 401) return;
    mount(root, alertBox('error', html`<p>${err.message}</p><p><button type="button" class="btn btn-ghost btn-sm" id="retry">Réessayer</button></p>`));
    $('#retry', root).addEventListener('click', navigate);
  } finally {
    clearTimeout(loading);
    if (current === visit) main.classList.remove('is-loading');
  }
  main.replaceChildren(root);
  scrollTo(0, 0);
}

async function start() {
  try {
    await refreshSession();
  } catch (err) {
    mount($('#app'), html`<div class="boot"><div class="boot-error">${alertBox('error', html`<p>${err.message}</p>`)}<button type="button" class="btn btn-primary" id="restart">Réessayer</button></div></div>`);
    $('#restart').addEventListener('click', start);
    return;
  }
  await navigate();
}

window.addEventListener('hashchange', navigate);
// Cliquer sur la page déjà ouverte la recharge
document.addEventListener('click', (e) => {
  const link = e.target.closest?.('a[href^="#/"]');
  if (link && link.getAttribute('href') === (location.hash || '#/')) navigate();
});
window.addEventListener('session-ended', async () => {
  state.session = { ...state.session, user: null };
  leave = null;
  visit++;
  removeShell();
  const auth = await import('./pages/auth.js');
  auth.renderLogin(start, 'Votre session est terminée : reconnectez-vous pour continuer.');
});

// Vérifie régulièrement s'il y a du nouveau, tant que la page est visible.
async function poll() {
  if (document.hidden || !me() || me().must_change_password) return;
  const before = state.session.lastNotification?.id || 0;
  try {
    await refreshSession();
  } catch {
    return;
  }
  if (!me()) return;
  updateShell(parseHash().path);
  const latest = state.session.lastNotification;
  if (!latest || latest.id <= before) return;
  toast(latest.message, 'info');
  if (live && !$('dialog[open]')) {
    const y = scrollY;
    await navigate();
    scrollTo(0, y);
  }
}
setInterval(poll, 45_000);
document.addEventListener('visibilitychange', () => !document.hidden && poll());

start();
