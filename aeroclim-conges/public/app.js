/* AEROCLIM – Gestion des congés : application côté navigateur (sans framework). */
(() => {
  'use strict';

  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal');
  const state = { me: null, types: [], typeMap: {}, planningMonth: null, adminFilters: { status: '', user_id: '', year: '' } };

  // ---------------- Utilitaires ----------------
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fmtDays = (n) => {
    const v = Math.round(Number(n || 0) * 100) / 100;
    return String(v).replace('.', ',');
  };
  const plural = (n, word) => `${fmtDays(n)} ${word}${Math.abs(n) > 1 ? 's' : ''}`;
  const frDate = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');
  const frDateLong = (s) =>
    s ? new Date(s + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const frDateTime = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
  const initials = (u) => `${u.first_name?.[0] || ''}${u.last_name?.[0] || ''}`.toUpperCase();
  const STATUS = { pending: 'En attente', approved: 'Acceptée', refused: 'Refusée', cancelled: 'Annulée' };
  const statusBadge = (s) => `<span class="badge ${esc(s)}">${STATUS[s] || esc(s)}</span>`;
  const typeChip = (code) => {
    const t = state.typeMap[code] || { label: 'Absence', color: '#555' };
    return `<span class="type-chip" style="--chip:${esc(t.color)}">${esc(t.label)}</span>`;
  };
  const periodText = (r) => {
    const tag = (t) => ` <span class="muted small">(${t})</span>`;
    if (r.start_date === r.end_date) {
      const half = r.start_period === 'pm' ? tag('après-midi') : r.end_period === 'am' ? tag('matin') : '';
      return `${frDate(r.start_date)}${half}`;
    }
    const s = frDate(r.start_date) + (r.start_period === 'pm' ? tag('après-midi') : '');
    const e = frDate(r.end_date) + (r.end_period === 'am' ? tag('matin') : '');
    return `${s} → ${e}`;
  };
  const isoToday = () => state.me?.today || new Date().toISOString().slice(0, 10);

  function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    document.getElementById('toasts').appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aeroclim' },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* réponse vide */
    }
    if (!res.ok) {
      const err = new Error(data?.error || `Erreur ${res.status}`);
      err.status = res.status;
      if (res.status === 401 && path !== '/login' && !isPublicRoute()) {
        state.me = null;
        renderLogin();
      }
      throw err;
    }
    return data;
  }

  function formData(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  function openModal(title, bodyHtml, footHtml = '') {
    $modal.innerHTML = `
      <div class="modal-head"><h2>${esc(title)}</h2><button type="button" data-close aria-label="Fermer">×</button></div>
      <div class="modal-body">${bodyHtml}</div>
      ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}`;
    $modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $modal.close()));
    if (!$modal.open) $modal.showModal();
    return $modal;
  }

  // ---------------- Icônes ----------------
  const ICON_BELL =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';

  // ---------------- Connexion ----------------
  function renderLogin(message) {
    $app.className = '';
    $app.innerHTML = `
      <div class="login-page">
        <div class="login-card">
          <div class="login-head">
            <img src="/img/logo" alt="AEROCLIM – Installation, maintenance, SAV">
            <p>Espace congés</p>
          </div>
          <form id="login-form" autocomplete="on">
            ${message ? `<div class="alert info">${esc(message)}</div>` : ''}
            <div id="login-error"></div>
            <div class="field">
              <label for="username">Identifiant ou adresse e-mail</label>
              <input id="username" name="username" placeholder="prenom.nom ou adresse e-mail" autocomplete="username" autocapitalize="none" spellcheck="false" required>
            </div>
            <div class="field">
              <label for="password">Mot de passe</label>
              <input id="password" name="password" type="password" autocomplete="current-password" required>
            </div>
            <button class="btn block" type="submit">Se connecter</button>
            <div class="login-links">
              <a href="#/mot-de-passe-oublie">Mot de passe oublié ?</a>
              <a href="#/premiere-connexion" class="first-login">Première connexion ? Créer mon mot de passe</a>
            </div>
            <p class="hint">Un problème ? Contactez Elodie Cordonnier ou Marco Morera.</p>
          </form>
        </div>
      </div>`;
    const form = document.getElementById('login-form');
    form.username.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        await api('/login', { method: 'POST', body: formData(form) });
        await boot();
      } catch (err) {
        document.getElementById('login-error').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
        btn.disabled = false;
      }
    });
  }

  // ---------------- Pages publiques : mot de passe oublié / première connexion ----------------
  const routePath = () => (location.hash || '#/').split('?')[0];
  const routeQuery = () => new URLSearchParams((location.hash || '').split('?')[1] || '');
  const PUBLIC_ROUTES = ['#/mot-de-passe-oublie', '#/premiere-connexion', '#/mot-de-passe'];
  const isPublicRoute = () => PUBLIC_ROUTES.includes(routePath());

  function publicCard(subtitle, inner) {
    $app.className = '';
    $app.innerHTML = `
      <div class="login-page">
        <div class="login-card">
          <div class="login-head">
            <img src="/img/logo" alt="AEROCLIM – Installation, maintenance, SAV">
            <p>${esc(subtitle)}</p>
          </div>
          <div class="login-body">${inner}</div>
        </div>
      </div>`;
  }

  function renderRequestLink(purpose) {
    const activate = purpose === 'activate';
    publicCard(
      activate ? 'Première connexion' : 'Mot de passe oublié',
      `<form id="link-form">
        <div class="alert info small">${
          activate
            ? "Saisissez <strong>votre adresse e-mail</strong> (celle communiquée à l'administration). Vous recevrez un e-mail de confirmation contenant un lien pour créer votre mot de passe."
            : 'Saisissez votre adresse e-mail ou votre identifiant. Vous recevrez un e-mail contenant un lien pour choisir un nouveau mot de passe.'
        }</div>
        <div id="link-msg"></div>
        <div class="field">
          <label for="login">${activate ? 'Adresse e-mail' : 'Adresse e-mail ou identifiant'}</label>
          <input id="login" name="login" ${activate ? 'type="email"' : ''} autocomplete="email" autocapitalize="none" spellcheck="false" required>
        </div>
        <button class="btn block" type="submit">Recevoir le lien par e-mail</button>
        <p class="hint"><a href="#/">← Retour à la connexion</a></p>
      </form>`
    );
    const form = document.getElementById('link-form');
    form.login.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      const box = document.getElementById('link-msg');
      btn.disabled = true;
      box.innerHTML = '<div class="alert info small">Envoi en cours…</div>';
      try {
        await api('/password/request', { method: 'POST', body: { purpose, login: form.login.value } });
        form.innerHTML = `
          <div class="alert success">
            <strong>C'est fait !</strong> Si « ${esc(form.login.value)} » correspond à un compte, un e-mail vient d'être envoyé.
            Ouvrez-le et cliquez sur le lien (valable ${activate ? '48 heures' : '1 heure'}).
          </div>
          <p class="small muted">Rien reçu après quelques minutes ? Vérifiez les courriers indésirables (spam).${
            activate ? " Si votre adresse n'a pas été enregistrée par l'administration, contactez Elodie Cordonnier ou Marco Morera." : ''
          }</p>
          <p class="hint"><a href="#/">← Retour à la connexion</a></p>`;
      } catch (err) {
        box.innerHTML = `<div class="alert error small">${esc(err.message)}</div>`;
        btn.disabled = false;
      }
    });
  }

  async function renderSetPassword() {
    const token = routeQuery().get('token') || '';
    publicCard('Choix du mot de passe', '<div class="spinner" style="margin:30px auto"></div>');
    let info;
    try {
      info = await api('/password/check', { method: 'POST', body: { token } });
    } catch (err) {
      publicCard(
        'Lien expiré',
        `<div class="alert error">${esc(err.message)}</div>
         <p><a class="btn block" href="#/mot-de-passe-oublie">Recevoir un nouveau lien</a></p>
         <p class="hint"><a href="#/premiere-connexion">Première connexion</a> · <a href="#/">Retour à la connexion</a></p>`
      );
      return;
    }
    const activate = info.purpose === 'activate';
    publicCard(
      activate ? 'Création de votre mot de passe' : 'Nouveau mot de passe',
      `<form id="set-form">
        <p><strong>Bonjour ${esc(info.first_name)} !</strong> ${activate ? 'Votre adresse e-mail est confirmée. ' : ''}Choisissez votre mot de passe.</p>
        <p class="small muted">Votre identifiant : <code>${esc(info.username)}</code> (vous pouvez aussi vous connecter avec votre adresse e-mail).</p>
        <div id="set-msg"></div>
        <div class="field"><label for="np">Mot de passe</label><input id="np" name="password" type="password" autocomplete="new-password" minlength="8" required>
          <div class="help">Au moins 8 caractères, avec au moins une lettre et un chiffre.</div></div>
        <div class="field"><label for="np2">Confirmer le mot de passe</label><input id="np2" name="confirm" type="password" autocomplete="new-password" minlength="8" required></div>
        <button class="btn block" type="submit">${activate ? 'Créer mon mot de passe' : 'Enregistrer mon nouveau mot de passe'}</button>
      </form>`
    );
    const form = document.getElementById('set-form');
    form.password.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const box = document.getElementById('set-msg');
      if (form.password.value !== form.confirm.value) {
        box.innerHTML = '<div class="alert error small">Les deux mots de passe ne correspondent pas.</div>';
        return;
      }
      try {
        await api('/password/reset', { method: 'POST', body: { token, password: form.password.value } });
        toast(activate ? 'Mot de passe créé. Bienvenue !' : 'Mot de passe modifié.');
        history.replaceState(null, '', '#/');
        await boot();
      } catch (err) {
        box.innerHTML = `<div class="alert error small">${esc(err.message)}</div>`;
      }
    });
  }

  function renderPublicRoute() {
    const path = routePath();
    if (path === '#/mot-de-passe') return renderSetPassword();
    return renderRequestLink(path === '#/premiere-connexion' ? 'activate' : 'reset');
  }

  function renderForcedPasswordChange() {
    $app.className = '';
    $app.innerHTML = `
      <div class="login-page">
        <div class="login-card">
          <div class="login-head">
            <img src="/img/logo" alt="AEROCLIM">
            <p>Bienvenue ${esc(state.me.user.first_name)} !</p>
          </div>
          <form id="pwd-form">
            <div class="alert info">Pour votre première connexion, choisissez un mot de passe personnel (au moins 8 caractères, avec une lettre et un chiffre).</div>
            <div id="pwd-error"></div>
            ${passwordFields()}
            <button class="btn block" type="submit">Enregistrer mon mot de passe</button>
            <p class="hint"><a href="#" id="logout-link">Se déconnecter</a></p>
          </form>
        </div>
      </div>`;
    document.getElementById('logout-link').addEventListener('click', (e) => {
      e.preventDefault();
      logout();
    });
    bindPasswordForm(document.getElementById('pwd-form'), document.getElementById('pwd-error'), boot);
  }

  function passwordFields() {
    return `
      <div class="field"><label for="pw-current">Mot de passe actuel</label><input id="pw-current" name="current" type="password" autocomplete="current-password" required></div>
      <div class="field"><label for="pw-new">Nouveau mot de passe</label><input id="pw-new" name="password" type="password" autocomplete="new-password" minlength="8" required></div>
      <div class="field"><label for="pw-confirm">Confirmer le nouveau mot de passe</label><input id="pw-confirm" name="confirm" type="password" autocomplete="new-password" minlength="8" required></div>`;
  }

  function bindPasswordForm(form, errorBox, onDone) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = formData(form);
      if (data.password !== data.confirm) {
        errorBox.innerHTML = '<div class="alert error">Les deux mots de passe ne correspondent pas.</div>';
        return;
      }
      try {
        await api('/me/password', { method: 'POST', body: data });
        toast('Mot de passe modifié.');
        form.reset();
        errorBox.innerHTML = '';
        onDone?.();
      } catch (err) {
        errorBox.innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
      }
    });
  }

  async function logout() {
    try {
      await api('/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    state.me = null;
    location.hash = '';
    renderLogin('Vous êtes déconnecté.');
  }

  // ---------------- Structure de page ----------------
  const NAV = [
    { hash: '#/', label: 'Accueil' },
    { hash: '#/nouvelle-demande', label: 'Nouvelle demande' },
    { hash: '#/mes-demandes', label: 'Mes demandes' },
    { hash: '#/planning', label: 'Planning' },
  ];
  const ADMIN_NAV = [
    { hash: '#/admin/demandes', label: 'Validation', badge: () => state.me.pendingToReview },
    { hash: '#/admin/salaries', label: 'Salariés' },
    { hash: '#/admin/paie', label: 'Paie' },
    { hash: '#/admin/parametres', label: 'Paramètres' },
  ];

  function renderShell() {
    const u = state.me.user;
    const current = location.hash || '#/';
    const link = (n, admin = false) => {
      const active = current === n.hash || (n.hash !== '#/' && current.startsWith(n.hash));
      const count = n.badge?.();
      return `<a href="${n.hash}" class="${active ? 'active' : ''} ${admin ? 'admin-link' : ''}">${esc(n.label)}${count ? `<span class="badge-count">${count}</span>` : ''}</a>`;
    };
    $app.className = '';
    $app.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href="#/"><img src="/img/logo" alt="AEROCLIM"><span>Congés</span></a>
          <nav>${NAV.map((n) => link(n)).join('')}${u.role === 'admin' ? ADMIN_NAV.map((n) => link(n, true)).join('') : ''}</nav>
          <div class="user-area">
            <button class="icon-btn" id="btn-notif" title="Notifications" aria-label="Notifications">${ICON_BELL}${state.me.unread ? `<span class="dot">${state.me.unread}</span>` : ''}</button>
            <button class="user-menu-btn" id="btn-user"><span class="avatar">${esc(initials(u))}</span><span class="name">${esc(u.first_name)} ${esc(u.last_name)}</span></button>
          </div>
        </div>
      </header>
      <div id="dropdown-host"></div>
      <main id="main"><div class="spinner" style="margin:60px auto"></div></main>
      <footer class="app-footer">AEROCLIM · Installation · Maintenance · SAV — Gestion des congés</footer>`;
    document.getElementById('btn-notif').addEventListener('click', toggleNotifications);
    document.getElementById('btn-user').addEventListener('click', toggleUserMenu);
  }

  function closeDropdown() {
    document.getElementById('dropdown-host').innerHTML = '';
    document.removeEventListener('click', outsideClick, true);
  }
  function outsideClick(e) {
    if (!e.target.closest('.dropdown') && !e.target.closest('#btn-notif') && !e.target.closest('#btn-user')) closeDropdown();
  }
  function showDropdown(html) {
    const host = document.getElementById('dropdown-host');
    host.innerHTML = `<div class="dropdown">${html}</div>`;
    setTimeout(() => document.addEventListener('click', outsideClick, true));
    return host.firstElementChild;
  }

  async function toggleNotifications() {
    const host = document.getElementById('dropdown-host');
    if (host.querySelector('.notif')) return closeDropdown();
    const list = await api('/notifications');
    const el = showDropdown(`
      <div class="notif">
        <header>Notifications ${list.some((n) => !n.is_read) ? '<button class="btn ghost small" id="read-all">Tout marquer comme lu</button>' : ''}</header>
        <div class="list">${
          list.length
            ? list
                .map(
                  (n) => `<div class="item ${n.is_read ? '' : 'unread'}">${esc(n.message)}<time>${frDateTime(n.created_at)}</time></div>`
                )
                .join('')
            : '<div class="empty">Aucune notification.</div>'
        }</div>
      </div>`);
    el.querySelector('#read-all')?.addEventListener('click', async () => {
      await api('/notifications/read-all', { method: 'POST' });
      state.me.unread = 0;
      closeDropdown();
      document.querySelector('#btn-notif .dot')?.remove();
    });
  }

  function toggleUserMenu() {
    const host = document.getElementById('dropdown-host');
    if (host.querySelector('.menu')) return closeDropdown();
    const u = state.me.user;
    const el = showDropdown(`
      <header><div>${esc(u.first_name)} ${esc(u.last_name)}<div class="muted small">${esc(u.username)}${u.role === 'admin' ? ' · Administrateur' : ''}</div></div></header>
      <div class="menu">
        <a href="#/profil">Mon profil et mot de passe</a>
        <button id="logout-btn">Se déconnecter</button>
      </div>`);
    el.querySelector('a').addEventListener('click', closeDropdown);
    el.querySelector('#logout-btn').addEventListener('click', logout);
  }

  // ---------------- Pages salarié ----------------
  // Compteurs des jours posés dans l'application (les droits à CP sont gérés par la caisse CIBTP)
  function counterCard(cls, title, value, rows, note) {
    return `
      <div class="balance ${cls}">
        <div class="title">${esc(title)}</div>
        <div class="value">${fmtDays(value)} <small>jour${Math.abs(value) > 1 ? 's' : ''}</small></div>
        ${note ? `<div class="muted small">${esc(note)}</div>` : ''}
        <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      </div>`;
  }

  function counterCards(counters, { single = false } = {}) {
    const st = state.me.leaveSettings || { cpDayMode: 'ouvrables', enabledTypes: ['cp'] };
    const cp = counters.byType.cp;
    const others = state.types.filter(
      (t) => t.code !== 'cp' && (st.enabledTypes.includes(t.code) || Object.values(counters.byType[t.code] || {}).some((v) => v > 0))
    );
    const otherTotal = others.reduce((sum, t) => sum + counters.byType[t.code].taken + counters.byType[t.code].upcoming, 0);
    const unit = st.cpDayMode === 'ouvrables' ? 'jours ouvrables (lundi au samedi)' : 'jours ouvrés (lundi au vendredi)';
    return `
      <div class="grid grid-3" ${single ? 'style="grid-template-columns:1fr"' : ''}>
        ${counterCard('cp', `Congés payés pris en ${counters.year}`, cp.taken, [
          ['À venir (acceptés)', fmtDays(cp.upcoming)],
          ['En attente de validation', fmtDays(cp.pending)],
          ['Total posé sur l\'année', fmtDays(cp.taken + cp.upcoming + cp.pending)],
        ], `Comptés en ${unit}`)}
        ${counterCard('next', `Autres absences en ${counters.year}`, otherTotal,
          others.map((t) => [t.label, fmtDays(counters.byType[t.code].taken + counters.byType[t.code].upcoming) + (counters.byType[t.code].pending ? ` (+${fmtDays(counters.byType[t.code].pending)} en attente)` : '')]),
          'Absences acceptées, passées et à venir')}
        <div class="balance rtt">
          <div class="title">Vos droits à congés payés</div>
          <p class="small" style="margin:10px 0 6px">AEROCLIM est affiliée à la <strong>caisse des congés payés du BTP (CIBTP)</strong> : c'est la caisse qui calcule vos droits et vous verse vos congés payés.</p>
          <p class="small muted" style="margin:0">Pour connaître votre solde, consultez votre espace salarié sur le site de la CIBTP. Cette application compte uniquement les jours posés.</p>
        </div>
      </div>`;
  }

  function yearSelector(id, year) {
    const y = Number(isoToday().slice(0, 4));
    return `<select id="${id}" style="width:auto">${[y + 1, y, y - 1, y - 2].map((v) => `<option ${v === year ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
  }

  async function pageDashboard(main) {
    const year = state.counterYear || Number(isoToday().slice(0, 4));
    const [me, requests] = await Promise.all([api(`/me?year=${year}`), api('/requests/mine')]);
    state.me = { ...state.me, ...me };
    const today = isoToday();
    const upcoming = requests.filter((r) => ['approved', 'pending'].includes(r.status) && r.end_date >= today).sort((a, b) => a.start_date.localeCompare(b.start_date));
    main.innerHTML = `
      <div class="page-head">
        <div><h1>Bonjour ${esc(me.user.first_name)}</h1><div class="muted">${esc(frDateLong(today))}</div></div>
        <div class="actions"><a class="btn" href="#/nouvelle-demande">+ Nouvelle demande</a></div>
      </div>
      ${me.user.role === 'admin' && !me.mailEnabled ? '<div class="alert error"><strong>Les e-mails de notification ne partent pas encore.</strong> <a href="#/admin/parametres">Configurer l\'adresse d\'envoi dans l\'onglet Paramètres</a>.</div>' : ''}
      ${me.user.role === 'admin' && me.pendingToReview ? `<div class="alert warning"><strong>${me.pendingToReview} demande(s)</strong> en attente de votre validation. <a href="#/admin/demandes">Les traiter</a></div>` : ''}
      <div class="filters" style="align-items:center"><strong>Mes compteurs</strong> ${yearSelector('counter-year', year)}</div>
      ${counterCards(me.counters)}
      <div class="card" style="margin-top:20px">
        <h2>Mes prochaines absences</h2>
        ${
          upcoming.length
            ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Type</th><th>Période</th><th>Jours</th><th>Statut</th></tr></thead><tbody>
              ${upcoming.map((r) => `<tr><td data-label="Type">${typeChip(r.type)}</td><td data-label="Période">${periodText(r)}</td><td class="num" data-label="Jours">${fmtDays(r.days)}</td><td data-label="Statut">${statusBadge(r.status)}</td></tr>`).join('')}
              </tbody></table></div>`
            : '<div class="empty"><strong>Aucune absence prévue</strong>Pensez à poser vos congés !</div>'
        }
      </div>
`;
    main.querySelector('#counter-year').addEventListener('change', (e) => {
      state.counterYear = Number(e.target.value);
      pageDashboard(main);
    });
  }

  async function pageNewRequest(main, { forUser } = {}) {
    const isAdminEntry = Boolean(forUser);
    const today = isoToday();
    const html = `
      <form id="req-form">
        <div id="req-error"></div>
        <div class="field">
          <label for="type">Type d'absence</label>
          <select id="type" name="type" required>
            ${state.types.filter((t) => t.enabled).map((t) => `<option value="${esc(t.code)}">${esc(t.label)}</option>`).join('')}
          </select>
        </div>
        <div class="row">
          <div class="field">
            <label for="start_date">Du</label>
            <input type="date" id="start_date" name="start_date" value="${today}" required>
          </div>
          <div class="field">
            <label for="end_date">Au (inclus)</label>
            <input type="date" id="end_date" name="end_date" value="${today}" required>
          </div>
        </div>
        <div class="row">
          <div class="field">
            <label>Premier jour</label>
            <div class="segmented">
              <label><input type="radio" name="start_period" value="full" checked>Journée entière</label>
              <label><input type="radio" name="start_period" value="pm">À partir de l'après-midi</label>
            </div>
          </div>
          <div class="field">
            <label>Dernier jour</label>
            <div class="segmented">
              <label><input type="radio" name="end_period" value="full" checked>Journée entière</label>
              <label><input type="radio" name="end_period" value="am">Matin seulement</label>
            </div>
          </div>
        </div>
        <div id="preview"></div>
        ${isAdminEntry ? '' : `<div class="row" id="validators-row">
          <div class="field">
            <label for="validator_id">Valideur prioritaire</label>
            <select id="validator_id" name="validator_id" required></select>
          </div>
          <div class="field">
            <label for="backup_validator_id">Second valideur</label>
            <select id="backup_validator_id" name="backup_validator_id"></select>
            <div class="help">Prévenu en même temps, il peut valider si le premier est absent.</div>
          </div>
        </div>`}
        <div class="field">
          <label for="comment">Commentaire <span class="muted">(facultatif)</span></label>
          <textarea id="comment" name="comment" maxlength="500" placeholder="Précision pour les administrateurs…"></textarea>
        </div>
        <button class="btn ${isAdminEntry ? 'secondary' : ''} block" type="submit" id="req-submit">${isAdminEntry ? "Enregistrer l'absence (acceptée d'office)" : 'Envoyer ma demande'}</button>
      </form>`;

    if (isAdminEntry) {
      openModal(`Saisir une absence – ${forUser.first_name} ${forUser.last_name}`, html);
    } else {
      main.innerHTML = `
        <div class="page-head"><h1>Nouvelle demande</h1></div>
        <div class="grid grid-2">
          <div class="card">${html}</div>
          <div>${counterCards(state.me.counters, { single: true })}</div>
        </div>`;
    }
    const root = isAdminEntry ? $modal : main;
    const form = root.querySelector('#req-form');
    if (!isAdminEntry) {
      const v = await api('/validators');
      const primarySel = form.querySelector('#validator_id');
      const backupSel = form.querySelector('#backup_validator_id');
      const opts = (selected) => v.validators.map((a) => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
      primarySel.innerHTML = opts(v.defaultPrimary);
      backupSel.innerHTML = `<option value="">— Aucun —</option>${opts(v.defaultBackup)}`;
      // Empêche de choisir deux fois la même personne
      const syncBackup = () => {
        [...backupSel.options].forEach((o) => (o.disabled = o.value && o.value === primarySel.value));
        if (backupSel.value === primarySel.value) {
          const other = v.validators.find((a) => String(a.id) !== primarySel.value);
          backupSel.value = other ? String(other.id) : '';
        }
      };
      primarySel.addEventListener('change', syncBackup);
      syncBackup();
    }
    const preview = root.querySelector('#preview');
    const submit = root.querySelector('#req-submit');
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const data = formData(form);
        if (data.end_date < data.start_date) {
          form.end_date.value = data.start_date;
          data.end_date = data.start_date;
        }
        form.end_date.min = data.start_date;
        try {
          const p = await api('/requests/preview', { method: 'POST', body: { ...data, user_id: forUser?.id } });
          preview.innerHTML = `
            <div class="preview-box"><div class="days">${fmtDays(p.days)}</div><div>jour${p.days > 1 ? 's' : ''} ${p.unit === 'ouvrables' ? 'ouvrable' : 'ouvré'}${p.days > 1 ? 's' : ''} décompté${p.days > 1 ? 's' : ''}<div class="small" style="color:#ccc">${p.unit === 'ouvrables' ? 'Du lundi au samedi, hors dimanches et jours fériés' : 'Du lundi au vendredi, hors jours fériés'}</div></div></div>
            ${p.warnings.map((w) => `<div class="alert ${p.blocking ? 'error' : 'warning'}">${esc(w)}</div>`).join('')}`;
          submit.disabled = p.blocking;
        } catch (err) {
          preview.innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
          submit.disabled = true;
        }
      }, 150);
    };
    form.addEventListener('input', refresh);
    form.addEventListener('change', refresh);
    refresh();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        if (isAdminEntry) {
          await api('/admin/requests', { method: 'POST', body: { ...formData(form), user_id: forUser.id } });
          $modal.close();
          toast('Absence enregistrée.');
          route();
        } else {
          await api('/requests', { method: 'POST', body: formData(form) });
          toast('Demande envoyée. Les valideurs ont été prévenus.');
          location.hash = '#/mes-demandes';
        }
      } catch (err) {
        root.querySelector('#req-error').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
        submit.disabled = false;
      }
    });
  }

  async function pageMyRequests(main) {
    const rows = await api('/requests/mine');
    const today = isoToday();
    main.innerHTML = `
      <div class="page-head"><h1>Mes demandes</h1><div class="actions"><a class="btn" href="#/nouvelle-demande">+ Nouvelle demande</a></div></div>
      <div class="card">
        ${
          rows.length
            ? `<div class="table-wrap"><table class="responsive">
              <thead><tr><th>Type</th><th>Période</th><th>Jours</th><th>Statut</th><th>Commentaires</th><th></th></tr></thead>
              <tbody>${rows
                .map((r) => {
                  const canCancel = r.status === 'pending' || (r.status === 'approved' && r.start_date > today);
                  return `<tr>
                    <td data-label="Type">${typeChip(r.type)}</td>
                    <td data-label="Période">${periodText(r)}<div class="muted small">Demandée le ${frDateTime(r.created_at)}</div></td>
                    <td class="num" data-label="Jours">${fmtDays(r.days)}</td>
                    <td data-label="Statut">${statusBadge(r.status)}${r.decided_by_first ? `<div class="muted small">par ${esc(r.decided_by_first)} ${esc(r.decided_by_last)}</div>` : r.status === 'pending' && r.validator_name ? `<div class="muted small">Chez ${esc(r.validator_name)}${r.backup_validator_name ? ` (puis ${esc(r.backup_validator_name)})` : ''}</div>` : ''}</td>
                    <td data-label="Commentaires">${r.comment ? `<div>${esc(r.comment)}</div>` : ''}${r.admin_comment ? `<div class="small"><strong>Admin :</strong> ${esc(r.admin_comment)}</div>` : ''}</td>
                    <td>${canCancel ? `<button class="btn ghost small" data-cancel="${r.id}">Annuler</button>` : ''}</td>
                  </tr>`;
                })
                .join('')}</tbody></table></div>`
            : '<div class="empty"><strong>Aucune demande pour le moment</strong><a href="#/nouvelle-demande">Faire une demande</a></div>'
        }
      </div>`;
    main.querySelectorAll('[data-cancel]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        if (!confirm('Annuler cette demande ?')) return;
        try {
          await api(`/requests/${btn.dataset.cancel}/cancel`, { method: 'POST' });
          toast('Demande annulée.');
          route();
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );
  }

  // ---------------- Planning ----------------
  async function pagePlanning(main) {
    if (!state.planningMonth) state.planningMonth = isoToday().slice(0, 7);
    const [y, m] = state.planningMonth.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const from = `${state.planningMonth}-01`;
    const to = `${state.planningMonth}-${String(daysInMonth).padStart(2, '0')}`;
    const data = await api(`/calendar?from=${from}&to=${to}`);
    const today = isoToday();
    const isAdmin = state.me.user.role === 'admin';
    const holidays = Object.fromEntries(data.holidays.map((h) => [h.date, h.label]));
    const days = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${state.planningMonth}-${String(d).padStart(2, '0')}`;
      const dow = new Date(date + 'T12:00:00').getDay();
      days.push({ date, d, dow, weekend: dow === 0 || dow === 6, holiday: holidays[date] });
    }
    const dowLetters = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
    const byUser = {};
    for (const ev of data.events) (byUser[ev.user_id] ||= []).push(ev);
    const colorOf = (type) => (type === 'absence' ? '#111111' : state.typeMap[type]?.color || '#555');

    const cellFor = (userId, day) => {
      const evs = (byUser[userId] || []).filter((e) => e.start_date <= day.date && e.end_date >= day.date);
      if (!evs.length || day.weekend || day.holiday) return '';
      const ev = evs[0];
      let part = 'full';
      if (ev.start_date === day.date && ev.start_period === 'pm') part = 'pm';
      if (ev.end_date === day.date && ev.end_period === 'am') part = part === 'pm' ? 'full' : 'am';
      const label = ev.type === 'absence' ? 'Absent' : state.typeMap[ev.type]?.label || 'Absence';
      const title = `${ev.first_name} ${ev.last_name} – ${label}${ev.status === 'pending' ? ' (en attente)' : ''}${part === 'am' ? ' – matin' : part === 'pm' ? ' – après-midi' : ''}`;
      return `<span class="cell ${part} ${ev.status === 'pending' ? 'pending' : ''}" style="--c:${esc(colorOf(ev.type))}" title="${esc(title)}"></span>`;
    };

    const onlyAbsent = main.dataset.onlyAbsent === '1';
    const users = onlyAbsent ? data.users.filter((u) => byUser[u.id]) : data.users;
    const monthLabel = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const absentToday = data.events.filter((e) => e.status === 'approved' && e.start_date <= today && e.end_date >= today);

    main.innerHTML = `
      <div class="page-head"><h1>Planning des absences</h1></div>
      ${
        today.slice(0, 7) === state.planningMonth
          ? `<div class="alert info"><strong>Absents aujourd'hui :</strong> ${absentToday.length ? absentToday.map((e) => esc(`${e.first_name} ${e.last_name}`)).join(', ') : 'personne'}</div>`
          : ''
      }
      <div class="card">
        <div class="planning-toolbar">
          <button class="btn ghost small" data-move="-1" aria-label="Mois précédent">◀</button>
          <div class="month">${esc(monthLabel)}</div>
          <button class="btn ghost small" data-move="1" aria-label="Mois suivant">▶</button>
          <button class="btn ghost small" data-move="0">Aujourd'hui</button>
          <label class="checkbox small" style="margin-left:auto"><input type="checkbox" id="only-absent" ${onlyAbsent ? 'checked' : ''}> Afficher seulement les absents</label>
        </div>
        <div class="planning">
          <table>
            <thead><tr><th class="name-col">Salarié</th>${days
              .map(
                (d) =>
                  `<th class="${d.weekend ? 'weekend' : ''} ${d.holiday ? 'holiday' : ''} ${d.date === today ? 'today' : ''}" title="${esc(d.holiday || '')}">${dowLetters[d.dow]}<br>${d.d}</th>`
              )
              .join('')}</tr></thead>
            <tbody>${
              users.length
                ? users
                    .map(
                      (u) =>
                        `<tr class="${u.id === state.me.user.id ? 'me' : ''}"><td class="name-col">${esc(u.last_name)} ${esc(u.first_name)}</td>${days
                          .map((d) => `<td class="${d.weekend ? 'weekend' : ''} ${d.holiday ? 'holiday' : ''}">${cellFor(u.id, d)}</td>`)
                          .join('')}</tr>`
                    )
                    .join('')
                : `<tr><td class="name-col" colspan="${days.length + 1}">Aucune absence ce mois-ci.</td></tr>`
            }</tbody>
          </table>
        </div>
        <div class="legend">
          ${isAdmin ? state.types.filter((t) => t.enabled).map((t) => `<span><i style="--c:${esc(t.color)}"></i>${esc(t.label)}</span>`).join('') : `<span><i style="--c:#111"></i>Absent (collègue)</span>${state.types.filter((t) => t.enabled).map((t) => `<span><i style="--c:${esc(t.color)}"></i>Mes ${esc(t.label.toLowerCase())}</span>`).join('')}`}
          <span><i style="--c:#bbb;opacity:.5;outline:2px dashed #888;outline-offset:-3px"></i>En attente de validation</span>
          <span><i style="--c:#fff5c2"></i>Jour férié</span>
        </div>
        ${data.holidays.length ? `<div class="muted small" style="margin-top:8px">Jours fériés : ${data.holidays.map((h) => `${esc(h.label)} (${frDate(h.date)})`).join(', ')}</div>` : ''}
      </div>`;
    main.querySelectorAll('[data-move]').forEach((b) =>
      b.addEventListener('click', () => {
        const delta = Number(b.dataset.move);
        if (delta === 0) state.planningMonth = isoToday().slice(0, 7);
        else {
          const d = new Date(Date.UTC(y, m - 1 + delta, 1));
          state.planningMonth = d.toISOString().slice(0, 7);
        }
        pagePlanning(main);
      })
    );
    main.querySelector('#only-absent').addEventListener('change', (e) => {
      main.dataset.onlyAbsent = e.target.checked ? '1' : '0';
      pagePlanning(main);
    });
  }

  // ---------------- Profil ----------------
  async function pageProfile(main) {
    const u = state.me.user;
    main.innerHTML = `
      <div class="page-head"><h1>Mon profil</h1></div>
      <div class="grid grid-2">
        <div class="card">
          <h2>Mes informations</h2>
          <p><strong>${esc(u.first_name)} ${esc(u.last_name)}</strong><br><span class="muted">Identifiant : ${esc(u.username)}</span>${u.role === 'admin' ? '<br><span class="badge admin">Administrateur</span>' : ''}</p>
          <form id="email-form">
            <div id="email-msg"></div>
            <div class="field">
              <label for="email">Adresse e-mail</label>
              <input id="email" name="email" type="email" value="${esc(u.email || '')}" placeholder="pour recevoir les notifications">
              <div class="help">Facultatif : vous recevrez un e-mail lorsque vos demandes sont traitées.</div>
            </div>
            <button class="btn secondary" type="submit">Enregistrer</button>
          </form>
        </div>
        <div class="card">
          <h2>Changer mon mot de passe</h2>
          <form id="pwd-form"><div id="pwd-error"></div>${passwordFields()}<button class="btn" type="submit">Modifier le mot de passe</button></form>
        </div>
      </div>
      ${u.role === 'admin' ? '<div class="alert info small">Les paramètres de l\'application (e-mail d\'envoi des notifications, valideurs par défaut…) sont dans l\'onglet <a href="#/admin/parametres">Paramètres</a>.</div>' : ''}`;
    bindPasswordForm(main.querySelector('#pwd-form'), main.querySelector('#pwd-error'));
    main.querySelector('#email-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/me', { method: 'PATCH', body: formData(e.target) });
        state.me.user = res.user;
        main.querySelector('#email-msg').innerHTML = '<div class="alert success">Adresse enregistrée.</div>';
      } catch (err) {
        main.querySelector('#email-msg').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
      }
    });
  }

  // ---------------- Administration : paramètres ----------------
  async function pageAdminSettings(main) {
    const st = await api('/admin/settings');
    const opt = (id, sel) => `<option value="${id}" ${id === sel ? 'selected' : ''}>`;
    main.innerHTML = `
      <div class="page-head">
        <div><h1>Paramètres</h1><div class="muted">Réservé aux administrateurs</div></div>
      </div>
      <div class="card" id="mail-card"></div>
      <div class="card">
        <h2>Congés et absences</h2>
        <p class="muted small">AEROCLIM est affiliée à la caisse des congés payés du BTP (CIBTP), qui calcule et verse les congés payés : l'application ne gère pas de solde, elle compte les jours posés.</p>
        <form id="leave-form">
          <div id="leave-msg"></div>
          <div class="field">
            <label for="s-mode">Décompte des congés payés</label>
            <select id="s-mode" name="cpDayMode">
              <option value="ouvrables" ${st.cpDayMode === 'ouvrables' ? 'selected' : ''}>Jours ouvrables – du lundi au samedi (règle de la caisse du BTP)</option>
              <option value="ouvres" ${st.cpDayMode === 'ouvres' ? 'selected' : ''}>Jours ouvrés – du lundi au vendredi</option>
            </select>
            <div class="help">S'applique aux nouvelles demandes. Les autres absences sont comptées en jours ouvrés.</div>
          </div>
          <label>Types d'absence proposés aux salariés</label>
          <div class="filters" style="margin-top:6px">
            ${st.leaveTypes
              .map(
                (t) => `<label class="checkbox small" style="margin-right:14px"><input type="checkbox" name="type" value="${esc(t.code)}" ${t.code === 'cp' ? 'checked disabled' : st.enabledTypes.includes(t.code) ? 'checked' : ''}> ${esc(t.label)}</label>`
              )
              .join('')}
          </div>
          <button class="btn secondary" type="submit">Enregistrer</button>
        </form>
      </div>
      <div class="grid grid-2">
        <div class="card">
          <h2>Valideurs proposés par défaut</h2>
          <p class="muted small">Pré-sélectionnés dans le formulaire « Nouvelle demande ». Le salarié peut toujours en choisir d'autres dans les menus déroulants.</p>
          <form id="validators-form">
            <div id="val-msg"></div>
            <div class="field"><label for="s-primary">Valideur prioritaire</label>
              <select id="s-primary" name="defaultValidator">${st.admins.map((a) => `${opt(a.id, st.defaultValidator)}${esc(a.name)}</option>`).join('')}</select></div>
            <div class="field"><label for="s-backup">Second valideur</label>
              <select id="s-backup" name="defaultBackup"><option value="">— Aucun —</option>${st.admins.map((a) => `${opt(a.id, st.defaultBackup)}${esc(a.name)}</option>`).join('')}</select></div>
            <div class="table-wrap small" style="margin-bottom:12px">
              <table><thead><tr><th>Administrateur</th><th>E-mail de notification</th></tr></thead><tbody>
                ${st.admins.map((a) => `<tr><td>${esc(a.name)}</td><td>${a.email ? esc(a.email) : '<span style="color:var(--red)">aucune adresse – ne recevra pas d\'e-mail</span>'}</td></tr>`).join('')}
              </tbody></table>
            </div>
            <p class="muted small">Les adresses se modifient dans l'onglet <a href="#/admin/salaries">Salariés</a>.</p>
            <button class="btn secondary" type="submit">Enregistrer</button>
          </form>
        </div>
        <div class="card">
          <h2>Adresse de l'application</h2>
          <p class="muted small">Ajoutée dans les e-mails pour ouvrir l'application d'un clic (ex. https://conges.aeroclim.fr une fois en ligne). Laisser vide pour ne pas mettre de lien.</p>
          <form id="url-form">
            <div id="url-msg"></div>
            <div class="field"><label for="s-url">Adresse (URL)</label><input id="s-url" name="appUrl" type="url" value="${esc(st.appUrl)}" placeholder="https://conges.aeroclim.fr"></div>
            <button class="btn secondary" type="submit">Enregistrer</button>
          </form>
        </div>
      </div>`;
    renderMailSettings(main.querySelector('#mail-card'));

    const save = async (body, box) => {
      try {
        const cur = await api('/admin/settings');
        await api('/admin/settings', {
          method: 'PUT',
          body: { defaultValidator: cur.defaultValidator, defaultBackup: cur.defaultBackup, appUrl: cur.appUrl, ...body },
        });
        box.innerHTML = '<div class="alert success small">Enregistré.</div>';
        toast('Paramètres enregistrés.');
      } catch (err) {
        box.innerHTML = `<div class="alert error small">${esc(err.message)}</div>`;
      }
    };
    main.querySelector('#validators-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      save({ defaultValidator: f.defaultValidator.value, defaultBackup: f.defaultBackup.value }, main.querySelector('#val-msg'));
    });
    main.querySelector('#leave-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const checked = [...f.querySelectorAll('input[name="type"]')].filter((i) => !i.disabled && i.checked).map((i) => i.value);
      const disabledTypes = st.leaveTypes.map((t) => t.code).filter((c) => c !== 'cp' && !checked.includes(c));
      await save({ cpDayMode: f.cpDayMode.value, disabledTypes }, main.querySelector('#leave-msg'));
      // Recharge la liste des types d'absence pour toute l'application
      state.types = await api('/leave-types');
      state.typeMap = Object.fromEntries(state.types.map((t) => [t.code, t]));
    });
    main.querySelector('#url-form').addEventListener('submit', (e) => {
      e.preventDefault();
      save({ appUrl: e.target.appUrl.value }, main.querySelector('#url-msg'));
    });
  }

  // ---------------- Administration : paramètres d'envoi des e-mails ----------------
  const MAIL_PRESETS = {
    ovh: { label: 'Adresse e-mail OVH (ex. conges@aeroclim.fr)', host: 'ssl0.ovh.net', port: 465, secure: true },
    gmail: { label: 'Gmail (mot de passe d\'application obligatoire)', host: 'smtp.gmail.com', port: 465, secure: true },
    other: { label: 'Autre fournisseur', host: '', port: 587, secure: false },
  };

  async function renderMailSettings(card) {
    const data = await api('/admin/mail-settings');
    const st = data.settings || {};
    const preset = Object.entries(MAIL_PRESETS).find(([k, p]) => k !== 'other' && p.host === st.host)?.[0] || (st.host ? 'other' : 'ovh');
    const p0 = st.host ? st : MAIL_PRESETS[preset];
    card.innerHTML = `
      <h2>Paramètres d'envoi des e-mails</h2>
      ${
        data.enabled
          ? `<div class="alert success small">Envoi configuré avec <strong>${esc(st.user || st.host)}</strong> via le serveur <strong>${esc(st.host)}</strong> (port ${esc(st.port)})${data.source === 'env' ? ' (fichier .env)' : ''}. Faites un test ci-dessous pour vérifier.</div>`
          : '<div class="alert warning small"><strong>Les e-mails ne partent pas encore.</strong> Renseignez ci-dessous la boîte e-mail qui enverra les notifications, enregistrez, puis faites un test.</div>'
      }
      <form id="mail-form">
        <div id="mail-msg"></div>
        <div class="field">
          <label for="m-preset">Fournisseur de la boîte d'envoi</label>
          <select id="m-preset">${Object.entries(MAIL_PRESETS).map(([k, p]) => `<option value="${k}" ${k === preset ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
        </div>
        <div class="row">
          <div class="field"><label for="m-user">Adresse de la boîte d'envoi</label><input id="m-user" name="user" type="email" value="${esc(st.user || '')}" placeholder="conges@aeroclim.fr" required autocomplete="off"></div>
          <div class="field"><label for="m-pass">Mot de passe de cette boîte</label><input id="m-pass" name="password" type="password" autocomplete="new-password" placeholder="${st.hasPassword ? '•••••••• (inchangé si vide)' : ''}" ${st.hasPassword ? '' : 'required'}></div>
        </div>
        <details ${preset === 'other' ? 'open' : ''}>
          <summary class="small muted" style="cursor:pointer;margin-bottom:10px">Réglages avancés (serveur, port, sécurité, expéditeur)</summary>
          <div class="row">
            <div class="field"><label for="m-host">Serveur SMTP</label><input id="m-host" name="host" value="${esc(p0.host || '')}" required></div>
            <div class="field"><label for="m-port">Port</label><input id="m-port" name="port" type="number" value="${esc(p0.port || 587)}" required></div>
          </div>
          <label class="checkbox small" style="margin-bottom:12px"><input type="checkbox" id="m-secure" name="secure" ${p0.secure ? 'checked' : ''}> Connexion SSL (port 465) – décocher pour STARTTLS (port 587)</label>
          <div class="field"><label for="m-from">Nom affiché de l'expéditeur <span class="muted">(facultatif)</span></label><input id="m-from" name="from" value="${esc(st.from || '')}" placeholder="AEROCLIM Congés <conges@aeroclim.fr>"></div>
        </details>
        <div class="filters">
          <button class="btn secondary" type="submit">Enregistrer les paramètres</button>
          ${data.source === 'app' ? '<button class="btn ghost small" type="button" id="mail-clear">Effacer</button>' : ''}
        </div>
      </form>
      <h3 style="margin-top:8px">Tester l'envoi</h3>
      <div class="filters">
        <input type="email" id="m-test-to" placeholder="adresse de destination du test" value="${esc(state.me.user.email || '')}" style="min-width:280px">
        <button class="btn yellow" type="button" id="mail-test">Envoyer un e-mail de test</button>
      </div>
      <div id="mail-test-msg"></div>`;

    const form = card.querySelector('#mail-form');
    const msg = card.querySelector('#mail-msg');
    card.querySelector('#m-preset').addEventListener('change', (e) => {
      const p = MAIL_PRESETS[e.target.value];
      if (e.target.value !== 'other') {
        form.host.value = p.host;
        form.port.value = p.port;
        form.secure.checked = p.secure;
      } else {
        card.querySelector('details').open = true;
      }
    });
    // Adresse Gmail saisie : sélectionne automatiquement le fournisseur Gmail
    form.user.addEventListener('input', () => {
      if (/@(gmail|googlemail)\.com$/i.test(form.user.value.trim()) && form.host.value !== MAIL_PRESETS.gmail.host) {
        const sel = card.querySelector('#m-preset');
        sel.value = 'gmail';
        sel.dispatchEvent(new Event('change'));
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/admin/mail-settings', {
          method: 'PUT',
          body: { host: form.host.value, port: Number(form.port.value), secure: form.secure.checked, user: form.user.value, password: form.password.value, from: form.from.value },
        });
        toast('Paramètres enregistrés. Faites un test d\'envoi.');
        state.me.mailEnabled = true;
        renderMailSettings(card);
      } catch (err) {
        msg.innerHTML = `<div class="alert error small">${esc(err.message)}</div>`;
      }
    });
    card.querySelector('#mail-clear')?.addEventListener('click', async () => {
      if (!confirm('Effacer les paramètres d\'envoi des e-mails ?')) return;
      await api('/admin/mail-settings', { method: 'DELETE' });
      renderMailSettings(card);
    });
    card.querySelector('#mail-test').addEventListener('click', async (e) => {
      const out = card.querySelector('#mail-test-msg');
      e.target.disabled = true;
      out.innerHTML = '<div class="alert info small">Envoi en cours… (jusqu\'à 20 secondes)</div>';
      try {
        const r = await api('/admin/test-email', { method: 'POST', body: { to: card.querySelector('#m-test-to').value } });
        out.innerHTML = `<div class="alert success small">E-mail de test envoyé à <strong>${esc(r.to)}</strong>. Vérifiez la boîte de réception (et les courriers indésirables).</div>`;
      } catch (err) {
        out.innerHTML = `<div class="alert error small"><strong>Échec de l'envoi.</strong> ${esc(err.message)}</div>`;
      } finally {
        e.target.disabled = false;
      }
    });
  }

  // ---------------- Administration : validation ----------------
  async function pageAdminRequests(main) {
    const f = state.adminFilters;
    const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    const [pending, rows, users] = await Promise.all([
      api('/admin/requests?status=pending'),
      api(`/admin/requests${params ? '?' + params : ''}`),
      api('/admin/users'),
    ]);
    const myId = state.me.user.id;
    state.me.pendingToReview = pending.filter((r) => r.user_id !== myId).length;
    const thisYear = Number(isoToday().slice(0, 4));
    const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2];

    main.innerHTML = `
      <div class="page-head">
        <h1>Validation des congés</h1>
        <div class="actions">
          <select id="export-year" style="width:auto">${years.map((yy) => `<option ${yy === thisYear ? 'selected' : ''}>${yy}</option>`).join('')}</select>
          <button class="btn secondary" id="export-btn">Exporter (Excel / CSV)</button>
        </div>
      </div>
      <div class="card">
        <h2>Demandes en attente <span class="badge pending">${pending.length}</span></h2>
        ${
          pending.length
            ? pending
                .map(
                  (r) => `
            <div class="request-card ${r.validator_id === myId ? 'mine' : ''}" data-id="${r.id}">
              <div class="head">
                <div>
                  <div class="who">${esc(r.first_name)} ${esc(r.last_name)}</div>
                  <div class="meta">${typeChip(r.type)} · ${periodText(r)} · <strong>${plural(r.days, 'jour')}</strong></div>
                  <div class="meta">Demandée le ${frDateTime(r.created_at)}${r.validator_name ? ` · Valideur prioritaire : <strong>${esc(r.validator_name)}</strong>${r.backup_validator_name ? `, second : ${esc(r.backup_validator_name)}` : ''}` : ''}</div>
                </div>
                <div>${r.validator_id === myId ? '<span class="badge priority">À vous en priorité</span> ' : r.backup_validator_id === myId ? '<span class="badge second">Vous êtes second valideur</span> ' : ''}${statusBadge(r.status)}</div>
              </div>
              ${r.comment ? `<div class="comment">« ${esc(r.comment)} »</div>` : ''}
              ${(r.warnings || []).map((w) => `<div class="alert warning small" style="margin:10px 0 0">${esc(w)}</div>`).join('')}
              ${r.others_absent?.length ? `<div class="alert info small" style="margin:10px 0 0">Déjà absents sur cette période : ${esc(r.others_absent.join(', '))}</div>` : ''}
              ${
                r.user_id === myId
                  ? '<div class="muted small" style="margin-top:10px">Votre propre demande doit être validée par l\'autre administrateur.</div>'
                  : `<div class="actions">
                      <input type="text" placeholder="Commentaire (obligatoire en cas de refus)" maxlength="500" data-comment>
                      <button class="btn success small" data-decide="approved">Accepter</button>
                      <button class="btn small" data-decide="refused">Refuser</button>
                    </div>`
              }
            </div>`
                )
                .join('')
            : '<div class="empty"><strong>Aucune demande en attente</strong>Tout est à jour.</div>'
        }
      </div>
      <div class="card">
        <h2>Historique des demandes</h2>
        <form class="filters" id="filters">
          <select name="status"><option value="">Tous les statuts</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <select name="user_id"><option value="">Tous les salariés</option>${users.map((u) => `<option value="${u.id}" ${String(f.user_id) === String(u.id) ? 'selected' : ''}>${esc(u.last_name)} ${esc(u.first_name)}</option>`).join('')}</select>
          <select name="year"><option value="">Toutes les années</option>${years.map((yy) => `<option ${String(f.year) === String(yy) ? 'selected' : ''}>${yy}</option>`).join('')}</select>
        </form>
        ${
          rows.length
            ? `<div class="table-wrap"><table class="responsive">
            <thead><tr><th>Salarié</th><th>Type</th><th>Période</th><th>Jours</th><th>Statut</th><th>Commentaires</th><th></th></tr></thead>
            <tbody>${rows
              .map(
                (r) => `<tr>
                  <td data-label="Salarié"><strong>${esc(r.last_name)}</strong> ${esc(r.first_name)}</td>
                  <td data-label="Type">${typeChip(r.type)}</td>
                  <td data-label="Période">${periodText(r)}</td>
                  <td class="num" data-label="Jours">${fmtDays(r.days)}</td>
                  <td data-label="Statut">${statusBadge(r.status)}${r.decided_by_first ? `<div class="muted small">${esc(r.decided_by_first)} ${esc(r.decided_by_last)}</div>` : ''}</td>
                  <td data-label="Commentaires" class="small">${r.comment ? esc(r.comment) : ''}${r.admin_comment ? `<div><strong>Admin :</strong> ${esc(r.admin_comment)}</div>` : ''}</td>
                  <td>${r.status === 'approved' && r.user_id !== myId ? `<button class="btn ghost small" data-admin-cancel="${r.id}">Annuler</button>` : ''}</td>
                </tr>`
              )
              .join('')}</tbody></table></div>`
            : '<div class="empty">Aucune demande ne correspond aux filtres.</div>'
        }
      </div>`;

    main.querySelectorAll('[data-decide]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const card = btn.closest('.request-card');
        const comment = card.querySelector('[data-comment]').value;
        if (btn.dataset.decide === 'refused' && !comment.trim()) {
          toast('Indiquez le motif du refus dans le champ commentaire.', 'error');
          card.querySelector('[data-comment]').focus();
          return;
        }
        btn.disabled = true;
        try {
          await api(`/admin/requests/${card.dataset.id}/decide`, { method: 'POST', body: { decision: btn.dataset.decide, comment } });
          toast(btn.dataset.decide === 'approved' ? 'Demande acceptée.' : 'Demande refusée.');
          route();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      })
    );
    main.querySelectorAll('[data-admin-cancel]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const comment = prompt("Motif de l'annulation (visible par le salarié) :");
        if (comment === null) return;
        try {
          await api(`/admin/requests/${btn.dataset.adminCancel}/decide`, { method: 'POST', body: { decision: 'cancelled', comment } });
          toast('Absence annulée.');
          route();
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );
    main.querySelector('#filters').addEventListener('change', (e) => {
      state.adminFilters = formData(e.currentTarget);
      pageAdminRequests(main);
    });
    main.querySelector('#export-btn').addEventListener('click', () => {
      window.location.href = `/api/admin/export.csv?year=${main.querySelector('#export-year').value}`;
    });
  }

  // ---------------- Administration : salariés ----------------
  async function pageAdminUsers(main) {
    const year = state.counterYear || Number(isoToday().slice(0, 4));
    const users = await api(`/admin/users?year=${year}`);
    const search = main.dataset.search || '';
    const onlyMissing = main.dataset.onlyMissing === '1';
    const filtered = users.filter(
      (u) =>
        `${u.last_name} ${u.first_name} ${u.username} ${u.email || ''}`.toLowerCase().includes(search.toLowerCase()) &&
        (!onlyMissing || (u.active && !u.email))
    );
    main.innerHTML = `
      <div class="page-head">
        <h1>Salariés <span class="muted" style="font-size:1rem">(${users.filter((u) => u.active).length} actifs)</span></h1>
        <div class="actions">
          <button class="btn yellow" id="invite-all" title="Envoie à chaque salarié qui ne s'est jamais connecté un e-mail pour créer son mot de passe">✉ Inviter les salariés par e-mail</button>
          <button class="btn" id="add-user">+ Ajouter un salarié</button>
        </div>
      </div>
      <div class="card">
        <div id="email-summary"></div>
        <div class="filters">
          <input type="search" id="search" placeholder="Rechercher un salarié ou une adresse…" value="${esc(search)}" style="min-width:260px">
          <label class="small" style="display:flex;align-items:center;gap:6px;margin:0">Compteurs de l'année ${yearSelector('users-year', year)}</label>
          <label class="checkbox small"><input type="checkbox" id="only-missing" ${onlyMissing ? 'checked' : ''}> Seulement les salariés sans e-mail</label>
        </div>
        <div class="table-wrap"><table class="responsive">
          <thead><tr><th>Salarié</th><th>Identifiant</th><th>E-mail</th><th>CP pris ${year}</th><th>CP à venir</th><th>Autres absences</th><th>En attente</th><th></th></tr></thead>
          <tbody>${filtered
            .map((u) => {
              const b = u.counters.byType;
              const pend = Object.values(b).reduce((sum, c) => sum + c.pending, 0);
              const other = Object.entries(b).filter(([k]) => k !== 'cp').reduce((sum, [, c]) => sum + c.taken + c.upcoming, 0);
              return `<tr class="${u.active ? '' : 'inactive'}">
                <td data-label="Salarié"><strong>${esc(u.last_name)}</strong> ${esc(u.first_name)} ${u.role === 'admin' ? '<span class="badge admin">Admin</span>' : ''}${u.active ? '' : ' <span class="badge cancelled">Désactivé</span>'}${u.must_change_password ? '<div class="muted small">Jamais connecté / mot de passe provisoire</div>' : ''}</td>
                <td data-label="Identifiant"><code>${esc(u.username)}</code></td>
                <td data-label="E-mail"><div class="email-cell"><input type="email" class="email-input ${u.email ? '' : 'empty'}" data-email="${u.id}" value="${esc(u.email || '')}" placeholder="Ajouter une adresse…" aria-label="Adresse e-mail de ${esc(u.first_name)} ${esc(u.last_name)}" autocomplete="off" spellcheck="false"><span class="email-state" aria-hidden="true"></span></div></td>
                <td class="num" data-label="CP pris">${fmtDays(b.cp.taken)}</td>
                <td class="num" data-label="CP à venir">${b.cp.upcoming ? fmtDays(b.cp.upcoming) : '–'}</td>
                <td class="num" data-label="Autres absences">${other ? fmtDays(other) : '–'}</td>
                <td class="num" data-label="En attente">${pend ? fmtDays(pend) : '–'}</td>
                <td style="white-space:nowrap"><button class="btn ghost small" data-edit="${u.id}">Gérer</button></td>
              </tr>`;
            })
            .join('')}</tbody>
        </table></div>
      </div>`;
    const searchInput = main.querySelector('#search');
    searchInput.addEventListener('input', () => {
      main.dataset.search = searchInput.value;
      clearTimeout(main._t);
      main._t = setTimeout(async () => {
        await pageAdminUsers(main);
        const s = main.querySelector('#search');
        s.focus();
        s.setSelectionRange(s.value.length, s.value.length);
      }, 200);
    });
    main.querySelector('#add-user').addEventListener('click', () => userForm(null, main));
    main.querySelector('#users-year').addEventListener('change', (e) => {
      state.counterYear = Number(e.target.value);
      pageAdminUsers(main);
    });
    main.querySelector('#invite-all').addEventListener('click', async () => {
      const eligible = users.filter((u) => u.active && u.must_change_password && u.email);
      const noEmail = users.filter((u) => u.active && u.must_change_password && !u.email).length;
      if (!eligible.length) {
        toast(noEmail ? `Aucun salarié à inviter : ${noEmail} salarié(s) jamais connecté(s) n'ont pas d'adresse e-mail.` : 'Tous les salariés se sont déjà connectés.', 'error');
        return;
      }
      if (!confirm(`Envoyer le lien de première connexion à ${eligible.length} salarié(s) jamais connecté(s) ?${noEmail ? `\n(${noEmail} autre(s) sans adresse e-mail ne recevront rien.)` : ''}`)) return;
      try {
        const r = await api('/admin/invite-all', { method: 'POST' });
        openModal(
          'Invitations envoyées',
          `<div class="alert success">${r.sent.length} e-mail(s) envoyé(s).</div>
           ${r.sent.length ? `<p class="small">${r.sent.map(esc).join(', ')}</p>` : ''}
           ${r.failed.length ? `<div class="alert error small"><strong>Échecs :</strong><br>${r.failed.map(esc).join('<br>')}</div>` : ''}
           <p class="small muted">Chaque salarié reçoit un lien valable 48 heures pour créer son mot de passe.</p>`,
          '<button class="btn" data-close>Fermer</button>'
        );
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    main.querySelector('#only-missing').addEventListener('change', (e) => {
      main.dataset.onlyMissing = e.target.checked ? '1' : '0';
      pageAdminUsers(main);
    });
    const renderEmailSummary = () => {
      const n = users.filter((u) => u.active && !u.email).length;
      main.querySelector('#email-summary').innerHTML = n
        ? `<div class="alert warning small"><strong>${n} salarié(s) actif(s) sans adresse e-mail</strong> : ils ne recevront les notifications que dans l'application. Saisissez les adresses directement dans la colonne « E-mail » ci-dessous (validez avec Entrée).</div>`
        : '<div class="alert success small">Tous les salariés actifs ont une adresse e-mail : ils recevront les notifications par e-mail.</div>';
    };
    renderEmailSummary();
    // Saisie des adresses e-mail directement dans le tableau
    main.querySelectorAll('[data-email]').forEach((input) => {
      const user = users.find((x) => x.id === Number(input.dataset.email));
      const state = input.parentElement.querySelector('.email-state');
      let saved = user.email || '';
      const save = async () => {
        const value = input.value.trim();
        input.value = value;
        if (value === saved) return;
        if (!input.checkValidity()) {
          input.classList.add('invalid');
          state.textContent = '✕';
          state.className = 'email-state err';
          toast(`Adresse e-mail invalide pour ${user.first_name} ${user.last_name}.`, 'error');
          return;
        }
        state.textContent = '…';
        state.className = 'email-state';
        try {
          await api(`/admin/users/${user.id}`, { method: 'PUT', body: { email: value } });
          saved = value;
          user.email = value || null;
          input.classList.remove('invalid');
          input.classList.toggle('empty', !value);
          state.textContent = '✓';
          state.className = 'email-state ok';
          renderEmailSummary();
          toast(value ? `Adresse enregistrée pour ${user.first_name} ${user.last_name}.` : `Adresse supprimée pour ${user.first_name} ${user.last_name}.`);
        } catch (err) {
          input.classList.add('invalid');
          state.textContent = '✕';
          state.className = 'email-state err';
          toast(err.message, 'error');
        }
      };
      input.addEventListener('change', save);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
        } else if (e.key === 'Escape') {
          input.value = saved;
          input.blur();
        }
      });
    });
    main.querySelectorAll('[data-edit]').forEach((b) =>
      b.addEventListener('click', () => userPanel(users.find((u) => u.id === Number(b.dataset.edit)), main))
    );
  }

  function userFormFields(u) {
    return `
      <div class="row">
        <div class="field"><label for="f-last">Nom</label><input id="f-last" name="last_name" value="${esc(u?.last_name || '')}" required></div>
        <div class="field"><label for="f-first">Prénom</label><input id="f-first" name="first_name" value="${esc(u?.first_name || '')}" required></div>
      </div>
      ${u ? '' : '<div class="field"><label for="f-username">Identifiant</label><input id="f-username" name="username" placeholder="automatique : prenom.nom"><div class="help">Laisser vide pour générer prenom.nom automatiquement.</div></div>'}
      <div class="field"><label for="f-email">E-mail</label><input id="f-email" name="email" type="email" value="${esc(u?.email || '')}" placeholder="facultatif – pour les notifications"></div>
      <div class="row">
        <div class="field"><label for="f-hire">Date d'entrée</label><input id="f-hire" name="hire_date" type="date" value="${esc(u?.hire_date || '')}"><div class="help">Sert au calcul des paniers repas le mois de l'entrée.</div></div>
        <div class="field"><label for="f-role">Rôle</label><select id="f-role" name="role"><option value="employee">Salarié</option><option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>Administrateur</option></select></div>
      </div>
      ${u ? `<label class="checkbox"><input type="checkbox" name="active" value="1" ${u.active ? 'checked' : ''}> Compte actif</label>` : ''}`;
  }

  function showPassword(username, password, title) {
    openModal(
      title,
      `<p>Communiquez ces informations au salarié. Il devra choisir un nouveau mot de passe à sa première connexion.</p>
       <p><strong>Identifiant :</strong> <code>${esc(username)}</code></p>
       <div class="password-reveal">${esc(password)}</div>
       <p class="muted small">Ce mot de passe ne sera plus affiché ensuite.</p>`,
      '<button class="btn" data-close>J\'ai noté</button>'
    );
  }

  function userForm(u, main) {
    openModal(
      u ? `Modifier – ${u.first_name} ${u.last_name}` : 'Ajouter un salarié',
      `<form id="user-form"><div id="user-error"></div>${userFormFields(u)}<div style="margin-top:16px"><button class="btn block" type="submit">${u ? 'Enregistrer' : 'Créer le compte'}</button></div></form>`
    );
    const form = $modal.querySelector('#user-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = formData(form);
      if (u) data.active = form.active.checked;
      try {
        if (u) {
          await api(`/admin/users/${u.id}`, { method: 'PUT', body: data });
          $modal.close();
          toast('Salarié mis à jour.');
        } else {
          const res = await api('/admin/users', { method: 'POST', body: data });
          showPassword(res.user.username, res.temporaryPassword, 'Compte créé');
        }
        pageAdminUsers(main);
      } catch (err) {
        form.querySelector('#user-error').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
      }
    });
  }

  async function userPanel(u, main) {
    const b = u.counters.byType;
    const year = u.counters.year;
    const otherRows = state.types
      .filter((t) => t.code !== 'cp' && (t.enabled || b[t.code].taken + b[t.code].upcoming + b[t.code].pending > 0))
      .map((t) => `<dt class="muted">${esc(t.label)} ${year}</dt><dd style="margin:0">${fmtDays(b[t.code].taken + b[t.code].upcoming)} j${b[t.code].pending ? ` (+${fmtDays(b[t.code].pending)} en attente)` : ''}</dd>`)
      .join('');
    openModal(
      `${u.first_name} ${u.last_name}`,
      `
      <div class="filters">
        <button class="btn secondary small" id="u-edit">Modifier la fiche</button>
        <button class="btn yellow small" id="u-absence">Saisir une absence</button>
        ${u.email ? '<button class="btn ghost small" id="u-invite">✉ Envoyer le lien de création de mot de passe</button>' : ''}
        <button class="btn ghost small" id="u-reset">Mot de passe provisoire</button>
        <button class="btn ghost small" id="u-history">Voir ses demandes</button>
      </div>
      <dl style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0 0 14px">
        <dt class="muted">Identifiant</dt><dd style="margin:0"><code>${esc(u.username)}</code></dd>
        <dt class="muted">E-mail</dt><dd style="margin:0">${esc(u.email || '—')}</dd>
        <dt class="muted">Entrée</dt><dd style="margin:0">${u.hire_date ? frDate(u.hire_date) : 'non renseignée'}</dd>
        <dt class="muted">CP pris ${year}</dt><dd style="margin:0"><strong>${fmtDays(b.cp.taken)} j</strong>${b.cp.upcoming ? ` · ${fmtDays(b.cp.upcoming)} j à venir` : ''}${b.cp.pending ? ` · ${fmtDays(b.cp.pending)} j en attente` : ''}</dd>
        ${otherRows}
      </dl>
      <p class="muted small">Les droits à congés payés sont calculés et versés par la caisse CIBTP : l'application compte uniquement les jours posés.</p>`
    );
    $modal.querySelector('#u-edit').addEventListener('click', () => userForm(u, main));
    $modal.querySelector('#u-absence').addEventListener('click', () => pageNewRequest(null, { forUser: u }));
    $modal.querySelector('#u-history').addEventListener('click', () => {
      $modal.close();
      state.adminFilters = { status: '', user_id: String(u.id), year: '' };
      location.hash = '#/admin/demandes';
    });
    $modal.querySelector('#u-invite')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const r = await api(`/admin/users/${u.id}/invite`, { method: 'POST' });
        toast(`Lien envoyé à ${r.to}.`);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        e.target.disabled = false;
      }
    });
    $modal.querySelector('#u-reset').addEventListener('click', async () => {
      if (!confirm(`Générer un nouveau mot de passe provisoire pour ${u.first_name} ${u.last_name} ?`)) return;
      try {
        const res = await api(`/admin/users/${u.id}/reset-password`, { method: 'POST' });
        showPassword(res.username, res.temporaryPassword, 'Nouveau mot de passe provisoire');
        pageAdminUsers(main);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  // ---------------- Administration : saisie de paie ----------------
  const PAY_COLS = [
    { key: 'meals', label: 'Paniers repas', short: 'Repas', step: 1, group: 'repas' },
    { key: 'abs_cp', label: 'Congés payés (j)', short: 'CP', step: 0.5, group: 'abs' },
    { key: 'abs_rtt', label: 'RTT (j)', short: 'RTT', step: 0.5, group: 'abs' },
    { key: 'abs_maladie', label: 'Arrêt maladie (j)', short: 'Maladie', step: 0.5, group: 'abs' },
    { key: 'abs_familial', label: 'Événement familial (j)', short: 'Év. fam.', step: 0.5, group: 'abs' },
    { key: 'abs_sans_solde', label: 'Congé sans solde (j)', short: 'Sans solde', step: 0.5, group: 'abs' },
    { key: 'abs_autre', label: 'Absence exceptionnelle (j)', short: 'Except.', step: 0.5, group: 'abs' },
    { key: 'absence_details', label: 'Détail des absences', short: 'Détail', text: true, wide: true, group: 'abs' },
    { key: 'overtime_25', label: 'Heures supplémentaires à 25 %', short: '25 %', step: 0.25, group: 'hs' },
    { key: 'overtime_50', label: 'Heures supplémentaires à 50 %', short: '50 %', step: 0.25, group: 'hs' },
    { key: 'bonus_amount', label: 'Primes (€)', short: 'Montant €', step: 0.01, group: 'prime' },
    { key: 'bonus_label', label: 'Motif de la prime', short: 'Motif', text: true, group: 'prime' },
    { key: 'travel_days', label: 'Jours de grand déplacement', short: 'Grands dépl. (j)', step: 1, group: 'dep' },
    { key: 'trip_count', label: "Nombre d'indemnités trajet", short: 'Trajets (nb)', step: 1, group: 'dep' },
    { key: 'advance', label: 'Acompte versé (€)', short: 'Montant €', step: 0.01, group: 'acompte' },
    { key: 'comment', label: 'Observations', short: 'Observations', text: true, wide: true, group: 'obs' },
  ];
  const PAY_GROUPS = [
    ['repas', ''], ['abs', 'Absences du mois (jours)'], ['hs', 'Heures sup.'], ['prime', 'Primes'],
    ['dep', 'Déplacements'], ['acompte', 'Acompte'], ['obs', ''],
  ];

  async function pageAdminPayroll(main) {
    main.classList.add('wide');
    if (!state.payrollMonth) state.payrollMonth = isoToday().slice(0, 7);
    const data = await api(`/admin/payroll/${state.payrollMonth}`);
    const closed = data.status === 'closed';
    // Colonnes d'absence : types utilisés dans l'entreprise (ex. pas de RTT) ; CP en jours ouvrables si réglé ainsi
    const COLS = PAY_COLS.filter((c) => !c.key.startsWith('abs_') || (data.absenceColumns || []).includes(c.key.slice(4))).map((c) =>
      c.key === 'abs_cp' && data.cpUnit === 'ouvrables' ? { ...c, label: 'Congés payés (jours ouvrables)', short: 'CP (ouvrables)' } : c
    );
    let dirty = false;
    const [y, m] = data.month.split('-').map(Number);

    const cellInput = (row, c) => {
      const v = row.entry[c.key];
      const dis = closed ? 'disabled' : '';
      if (c.text) return `<input type="text" class="pay-text ${c.wide ? 'wide' : ''}" data-f="${c.key}" value="${esc(v || '')}" maxlength="${c.key === 'absence_details' ? 1000 : 300}" aria-label="${esc(c.label)}" ${dis}>`;
      const val = Number(v || 0);
      return `<input type="number" inputmode="decimal" class="pay-num ${val ? 'has' : ''}" data-f="${c.key}" value="${val}" min="0" step="${c.step}" aria-label="${esc(c.label)}" ${dis}>`;
    };

    main.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Saisie de paie</h1>
          <div class="muted">Éléments variables à transmettre pour les fiches de paie</div>
        </div>
        <div class="actions">
          ${closed ? '' : '<button class="btn" id="pay-save">Enregistrer</button>'}
          <button class="btn yellow" id="pay-export">Télécharger Excel</button>
          ${closed ? '<button class="btn ghost" id="pay-reopen">Rouvrir le mois</button>' : '<button class="btn secondary" id="pay-close">Clôturer le mois</button>'}
        </div>
      </div>
      <div class="card">
        <div class="planning-toolbar">
          <button class="btn ghost small" data-pmove="-1" aria-label="Mois précédent">◀</button>
          <div class="month">${esc(data.label)}</div>
          <button class="btn ghost small" data-pmove="1" aria-label="Mois suivant">▶</button>
          ${closed ? `<span class="badge approved">Clôturé par ${esc(data.closed_by || '')} le ${frDateTime(data.closed_at)}</span>` : '<span class="badge pending">Saisie en cours</span>'}
          <span class="muted small" style="margin-left:auto">${data.workingDays} jours ouvrés dans le mois</span>
        </div>
        ${
          closed
            ? '<div class="alert success small">Le mois est clôturé : la saisie est figée. Téléchargez le fichier Excel pour l\'envoyer en paie. Pour corriger, rouvrez le mois.</div>'
            : `<div class="alert info small">Les absences et les paniers repas sont préremplis à partir des congés acceptés (repas = jours ouvrés du mois, du lundi au vendredi, moins les jours d'absence). Les lignes <em>en italique</em> n'ont pas encore été enregistrées. Pensez à <strong>Enregistrer</strong>, puis à <strong>Clôturer le mois</strong> une fois la saisie terminée.</div>
               <div class="filters"><button class="btn ghost small" id="pay-sync">Reprendre les absences depuis les congés acceptés</button></div>`
        }
        <div class="pay-wrap">
          <table class="pay-table">
            <colgroup><col class="c-name">${COLS.map((c) => `<col class="${c.text ? (c.wide ? 'c-wide' : 'c-text') : c.key === 'bonus_amount' || c.key === 'advance' ? 'c-money' : 'c-num'}">`).join('')}</colgroup>
            <thead>
              <tr class="groups"><th class="name-col"></th>${PAY_GROUPS.map(([g, l]) => `<th colspan="${COLS.filter((c) => c.group === g).length}" class="g-${g}">${esc(l)}</th>`).join('')}</tr>
              <tr><th class="name-col">Salarié</th>${COLS.map((c) => `<th title="${esc(c.label)}" class="g-${c.group}">${esc(c.short)}</th>`).join('')}</tr>
            </thead>
            <tbody>
              ${data.rows
                .map(
                  (r) => `<tr data-uid="${r.user.id}" class="${r.saved ? '' : 'unsaved'}">
                    <td class="name-col"><strong>${esc(r.user.last_name)}</strong> ${esc(r.user.first_name)}${r.differs ? ' <span class="warn" title="Les absences saisies ne correspondent plus aux congés acceptés dans l\'application">⚠</span>' : ''}</td>
                    ${COLS.map((c) => `<td class="g-${c.group}">${cellInput(r, c)}</td>`).join('')}
                  </tr>`
                )
                .join('')}
            </tbody>
            <tfoot><tr><td class="name-col">TOTAL</td>${COLS.map((c) => `<td data-total="${c.key}">${c.text ? '' : ''}</td>`).join('')}</tr></tfoot>
          </table>
        </div>
      </div>`;

    const rowsById = Object.fromEntries(data.rows.map((r) => [String(r.user.id), r]));
    const updateTotals = () => {
      for (const c of COLS) {
        if (c.text) continue;
        let t = 0;
        main.querySelectorAll(`tbody input[data-f="${c.key}"]`).forEach((i) => (t += Number(String(i.value).replace(',', '.')) || 0));
        const cell = main.querySelector(`[data-total="${c.key}"]`);
        cell.textContent = fmtDays(t) + (c.key === 'bonus_amount' || c.key === 'advance' ? ' €' : '');
      }
    };
    updateTotals();

    main.querySelector('tbody').addEventListener('input', (e) => {
      if (!e.target.matches('input')) return;
      dirty = true;
      if (e.target.type === 'number') e.target.classList.toggle('has', Number(e.target.value) > 0);
      updateTotals();
    });

    const collect = () =>
      [...main.querySelectorAll('tbody tr[data-uid]')].map((tr) => {
        const entry = { user_id: Number(tr.dataset.uid) };
        tr.querySelectorAll('input[data-f]').forEach((i) => (entry[i.dataset.f] = i.value));
        return entry;
      });

    const save = async (quiet) => {
      await api(`/admin/payroll/${data.month}`, { method: 'PUT', body: { entries: collect() } });
      dirty = false;
      if (!quiet) toast('Saisie enregistrée.');
    };

    const go = async (fn) => {
      try {
        await fn();
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    main.querySelectorAll('[data-pmove]').forEach((b) =>
      b.addEventListener('click', () => {
        if (dirty && !confirm('Des modifications ne sont pas enregistrées. Changer de mois quand même ?')) return;
        state.payrollMonth = new Date(Date.UTC(y, m - 1 + Number(b.dataset.pmove), 1)).toISOString().slice(0, 7);
        pageAdminPayroll(main);
      })
    );
    main.querySelector('#pay-save')?.addEventListener('click', () => go(async () => {
      await save();
      pageAdminPayroll(main);
    }));
    main.querySelector('#pay-sync')?.addEventListener('click', () => {
      main.querySelectorAll('tbody tr[data-uid]').forEach((tr) => {
        const r = rowsById[tr.dataset.uid];
        for (const c of COLS.filter((x) => x.group === 'abs')) {
          const input = tr.querySelector(`[data-f="${c.key}"]`);
          input.value = c.key === 'absence_details' ? r.computed.details : r.computed.byType[c.key.slice(4)] || 0;
          if (input.type === 'number') input.classList.toggle('has', Number(input.value) > 0);
        }
        tr.querySelector('.warn')?.remove();
      });
      dirty = true;
      updateTotals();
      toast('Absences reprises. Vérifiez les paniers repas puis enregistrez.');
    });
    main.querySelector('#pay-close')?.addEventListener('click', () => go(async () => {
      if (!confirm(`Clôturer la saisie de ${data.label} ? Elle ne sera plus modifiable (sauf réouverture).`)) return;
      await save(true);
      await api(`/admin/payroll/${data.month}/close`, { method: 'POST' });
      toast('Mois clôturé. Le fichier Excel est prêt.');
      pageAdminPayroll(main);
    }));
    main.querySelector('#pay-reopen')?.addEventListener('click', () => go(async () => {
      if (!confirm(`Rouvrir la saisie de ${data.label} pour la modifier ?`)) return;
      await api(`/admin/payroll/${data.month}/reopen`, { method: 'POST' });
      pageAdminPayroll(main);
    }));
    main.querySelector('#pay-export').addEventListener('click', () => go(async () => {
      if (dirty) {
        if (!confirm('Enregistrer les modifications avant de télécharger ?')) return;
        await save(true);
      }
      window.location.href = `/api/admin/payroll/${data.month}/export.xlsx`;
    }));
  }

  // ---------------- Routeur ----------------
  const ROUTES = {
    '#/': pageDashboard,
    '#/nouvelle-demande': pageNewRequest,
    '#/mes-demandes': pageMyRequests,
    '#/planning': pagePlanning,
    '#/profil': pageProfile,
    '#/admin/demandes': pageAdminRequests,
    '#/admin/salaries': pageAdminUsers,
    '#/admin/paie': pageAdminPayroll,
    '#/admin/parametres': pageAdminSettings,
  };

  async function route() {
    if (isPublicRoute()) return renderPublicRoute();
    if (!state.me) return renderLogin();
    if (state.me.user.must_change_password) return renderForcedPasswordChange();
    const hash = location.hash || '#/';
    let page = ROUTES[hash];
    if (!page || (hash.startsWith('#/admin') && state.me.user.role !== 'admin')) {
      location.hash = '#/';
      return;
    }
    if ($modal.open) $modal.close();
    // Rafraîchit les compteurs (notifications, demandes à valider)
    try {
      state.me = { ...state.me, ...(await api('/me')) };
    } catch {
      return;
    }
    renderShell();
    const main = document.getElementById('main');
    try {
      await page(main);
    } catch (err) {
      if (err.status !== 401) main.innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
    }
    window.scrollTo(0, 0);
  }

  async function boot() {
    try {
      state.me = await api('/me');
    } catch {
      state.me = null;
      return isPublicRoute() ? renderPublicRoute() : renderLogin();
    }
    if (!state.types.length) {
      state.types = await api('/leave-types');
      state.typeMap = Object.fromEntries(state.types.map((t) => [t.code, t]));
    }
    route();
  }

  window.addEventListener('hashchange', route);
  boot();
})();
