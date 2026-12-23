// Cadre de l'application : menu latéral sur ordinateur, barre du haut et barre du bas sur téléphone.

import { $, $$, html, mount } from '../core/dom.js';
import { api, refreshSession } from '../core/api.js';
import { icon } from '../core/icons.js';
import { ago } from '../core/format.js';
import { state, me, isAdmin, fullName, initials, prefs } from '../core/state.js';
import { busy, closePopover, openDialog, popover } from '../core/ui.js';

const MINE = [
  { path: '#/', label: 'Accueil', icon: 'home' },
  { path: '#/nouvelle-demande', label: 'Nouvelle demande', icon: 'add' },
  { path: '#/mes-demandes', label: 'Mes demandes', icon: 'requests' },
  { path: '#/planning', label: 'Planning', icon: 'planning' },
];
const ADMIN = [
  { path: '#/admin/demandes', label: 'À valider', icon: 'approve', badge: true },
  { path: '#/admin/salaries', label: 'Salariés', icon: 'users' },
  { path: '#/admin/paie', label: 'Paie', icon: 'pay' },
  { path: '#/admin/parametres', label: 'Paramètres', icon: 'settings' },
];
// Barre du bas (téléphone) : cinq accès, l'ajout au centre
const tabs = () =>
  isAdmin()
    ? [MINE[0], ADMIN[0], MINE[1], MINE[3], { menu: true, label: 'Menu', icon: 'menu' }]
    : [MINE[0], { ...MINE[2], label: 'Demandes' }, MINE[1], MINE[3], { path: '#/profil', label: 'Profil', icon: 'user' }];

const sideLink = (n) => html`<a href="${n.path}" data-nav="${n.path}" title="${n.label}">${icon(n.icon)}<span>${n.label}</span>${n.badge && html`<b class="count" data-pending hidden></b>`}</a>`;

export function renderShell(path) {
  const app = $('#app');
  if (!$('.shell', app)) {
    const u = me();
    mount(
      app,
      html`<div class="shell">
        <aside class="side">
          <a class="side-brand" href="#/" aria-label="AEROCLIM, retour à l'accueil"><img class="logo" src="/img/logo-aeroclim.webp" width="960" height="268" alt=""><img class="mascot" src="/img/pingouin.webp" width="232" height="344" alt=""></a>
          <nav class="side-nav" aria-label="Menu principal">
            <p class="side-group">Mon espace</p>
            ${MINE.map(sideLink)}
            ${isAdmin() && html`<p class="side-group">Administration</p>${ADMIN.map(sideLink)}`}
          </nav>
          <div class="side-foot">
            <button type="button" class="side-row" data-open-notifications aria-haspopup="true" aria-expanded="false" title="Notifications">${icon('bell')}<span>Notifications</span><b class="count" data-unread hidden></b></button>
            <button type="button" class="side-row side-user" data-open-account aria-haspopup="true" aria-expanded="false" title="${fullName(u)}"><i class="avatar" aria-hidden="true">${initials(u)}</i><span class="who"><strong>${fullName(u)}</strong><small>${isAdmin() ? 'Administrateur' : u.username}</small></span></button>
            <button type="button" class="side-row side-toggle" id="side-toggle"></button>
          </div>
        </aside>
        <header class="bar">
          <a href="#/" aria-label="AEROCLIM, retour à l'accueil"><img src="/img/logo-aeroclim.webp" width="960" height="268" alt=""></a>
          <button type="button" class="btn-icon" data-open-notifications aria-haspopup="true" aria-expanded="false" aria-label="Notifications">${icon('bell')}<b class="count" data-unread hidden></b></button>
          <button type="button" class="btn-icon" data-open-account aria-haspopup="true" aria-expanded="false" aria-label="Mon compte"><i class="avatar" aria-hidden="true">${initials(u)}</i></button>
        </header>
        <main id="main" tabindex="-1"></main>
        <nav class="tabbar" aria-label="Menu principal">
          ${tabs().map((t, i) =>
            t.menu
              ? html`<button type="button" id="tab-menu">${icon(t.icon)}<span>${t.label}</span></button>`
              : html`<a href="${t.path}" data-nav="${t.path}" class="${i === 2 && 'tab-add'}">${icon(i === 2 ? 'plus' : t.icon)}<span>${i === 2 ? 'Demander' : t.label}</span>${t.badge && html`<b class="count" data-pending hidden></b>`}</a>`
          )}
        </nav>
      </div>`
    );
    $$('[data-open-notifications]', app).forEach((b) => b.addEventListener('click', () => openNotifications(b)));
    $$('[data-open-account]', app).forEach((b) => b.addEventListener('click', () => openAccount(b)));
    $('#tab-menu', app)?.addEventListener('click', openMenuSheet);
    $('#side-toggle', app).addEventListener('click', () => {
      prefs.set('menu', $('.shell').classList.contains('is-rail') ? 'large' : 'reduit');
      applyRail(currentPath);
    });
  }
  updateShell(path);
  return $('#main');
}

export function removeShell() {
  closePopover();
  $('.shell')?.remove();
}

let currentPath = '#/';

/** Le menu se réduit aux icônes si on l'a demandé, ou sur la page Paie quand l'écran est trop étroit pour le tableau. */
function applyRail(path) {
  const shell = $('.shell');
  if (!shell) return;
  const choice = prefs.get('menu');
  const needsRoom = path === '#/admin/paie' && innerWidth < 1640;
  const rail = choice === 'reduit' || (choice !== 'large' && needsRoom) || (choice === 'large' && path === '#/admin/paie' && innerWidth < 1500);
  shell.classList.toggle('is-rail', rail);
  const label = rail ? 'Agrandir le menu' : 'Réduire le menu';
  const toggle = $('#side-toggle');
  toggle.title = label;
  mount(toggle, html`${icon(rail ? 'expand' : 'collapse')}<span>${label}</span>`);
}
window.addEventListener('resize', () => applyRail(currentPath));

/** Met à jour la page active et les compteurs, sans redessiner le menu. */
export function updateShell(path) {
  if (!$('.shell')) return;
  currentPath = path;
  applyRail(path);
  $$('[data-nav]').forEach((a) => (a.dataset.nav === path ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  // Un administrateur qui ne valide pas les congés consulte les demandes sans être sollicité
  $$('[data-nav="#/admin/demandes"]').forEach((a) => (a.title = $('span', a).textContent = me()?.can_validate ? 'À valider' : 'Demandes'));
  const { unread = 0, pendingToReview = 0 } = state.session || {};
  const set = (selector, n, label) =>
    $$(selector).forEach((el) => {
      el.hidden = !n;
      el.textContent = n > 99 ? '99+' : n;
      el.setAttribute('aria-label', `${n} ${label}`);
    });
  set('[data-unread]', unread, unread > 1 ? 'non lues' : 'non lue');
  set('[data-pending]', pendingToReview, 'à valider');
}

// ---------- Notifications ----------
async function openNotifications(anchor) {
  const el = popover(anchor, html`<div class="pop-head"><h2>Notifications</h2></div><div class="page-loading"><span class="spinner"></span></div>`, { cls: 'pop-notifications' });
  if (!el) return;
  let list;
  try {
    list = await api.get('/notifications');
  } catch (err) {
    return mount(el, html`<div class="pop-head"><h2>Notifications</h2></div><p class="pop-empty">${err.message}</p>`);
  }
  mount(
    el,
    html`<div class="pop-head"><h2>Notifications</h2>${list.some((n) => !n.is_read) && html`<button type="button" class="link" id="read-all">Tout marquer comme lu</button>`}</div>
      ${list.length
        ? html`<ul class="pop-list">${list.map(
            (n) => html`<li><a href="${n.link || '#/'}" data-id="${n.id}" class="${!n.is_read && 'unread'}"><span>${n.message}</span><time>${ago(n.created_at)}</time></a></li>`
          )}</ul>`
        : html`<p class="pop-empty">Aucune notification pour le moment.</p>`}`
  );
  $('#read-all', el)?.addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      await api.post('/notifications/read-all');
      await refreshSession();
      updateShell(currentPath);
      closePopover();
    })
  );
  el.addEventListener('click', async (e) => {
    const a = e.target.closest('a[data-id]');
    if (!a) return;
    closePopover();
    if (a.classList.contains('unread')) {
      await api.post(`/notifications/${a.dataset.id}/read`).catch(() => {});
      await refreshSession().catch(() => {});
      updateShell(currentPath);
    }
  });
}

// ---------- Compte ----------
async function logout() {
  await api.post('/logout').catch(() => {});
  state.session = { ...state.session, user: null };
  location.hash = '#/';
  location.reload();
}

function openAccount(anchor) {
  const u = me();
  const el = popover(
    anchor,
    html`<div class="pop-user"><strong>${fullName(u)}</strong><small>${u.email || u.username}</small></div>
      <div class="pop-menu"><a href="#/profil">${icon('user')}Mon profil et mot de passe</a><button type="button" id="logout">${icon('logout')}Se déconnecter</button></div>
      <p class="pop-version">Version ${state.session.version}</p>`,
    { cls: 'pop-account' }
  );
  if (!el) return;
  $('a', el).addEventListener('click', closePopover);
  $('#logout', el).addEventListener('click', logout);
}

function openMenuSheet() {
  const links = [MINE[2], ...ADMIN.slice(1), { path: '#/profil', label: 'Mon profil', icon: 'user' }];
  const d = openDialog({
    title: 'Menu',
    kind: 'sheet',
    body: html`<nav class="sheet-nav" aria-label="Autres pages">${links.map((n) => html`<a href="${n.path}">${icon(n.icon)}${n.label}</a>`)}<button type="button" id="sheet-logout">${icon('logout')}Se déconnecter</button></nav>`,
  });
  d.addEventListener('click', (e) => e.target.closest('a') && d.close());
  $('#sheet-logout', d).addEventListener('click', logout);
}
