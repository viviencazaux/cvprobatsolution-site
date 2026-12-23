// Salariés : adresses e-mail, compteurs, accès, invitations.

import { $, debounce, formValues, html, mount, on } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { count, dateOfStamp, dateShort, fold, num, plural, today } from '../core/format.js';
import { enabledTypes, fullName, initials, me, state, types } from '../core/state.js';
import { alertBox, askConfirm, busy, openDialog, toast, yearOptions } from '../core/ui.js';
import { openAbsenceDialog } from '../parts/absence-dialog.js';

export const title = 'Salariés';

/** Salarié en poste. Un compte retiré du planning et de la paie donne seulement accès à l'application. */
const isStaff = (u) => u.active && u.on_planning;
const FILTERS = {
  '': ['Tous les salariés', isStaff],
  'sans-email': ['Sans adresse e-mail', (u) => isStaff(u) && !u.email],
  'jamais-connectes': ['Jamais connectés', (u) => isStaff(u) && u.must_change_password],
  'sans-equipe': ['Sans équipe', (u) => isStaff(u) && !u.team],
  administrateurs: ['Administrateurs', (u) => u.active && u.role === 'admin'],
  desactives: ['Comptes désactivés', (u) => !u.active],
};
/** Équipes existantes, dans l'ordre : « TRAVAUX 2 » avant « TRAVAUX 10 ». */
const teamsOf = (users) => [...new Set(users.filter(isStaff).map((u) => u.team).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
const totals = (u) => {
  const c = u.counters.byType;
  const others = Object.entries(c).filter(([k]) => k !== 'cp').map(([, v]) => v);
  return {
    cp: c.cp.taken,
    next: c.cp.upcoming,
    other: others.reduce((s, v) => s + v.taken + v.upcoming, 0),
    pending: Object.values(c).reduce((s, v) => s + v.pending, 0),
  };
};
const cell = (n) => (n ? num(n) : html`<span class="muted">–</span>`);
/** Accès et présence en quelques mots : « · administrateur · part le 12/03/2027 » */
const standing = (u) =>
  [
    u.role === 'admin' && 'administrateur',
    u.departure_date ? `${u.active ? 'part' : 'sorti'} le ${dateShort(u.departure_date)}` : !u.active && 'désactivé',
    u.active && u.must_change_password && 'jamais connecté',
  ].filter(Boolean).map((text) => ` · ${text}`).join('');

export async function render(root, { query }) {
  const thisYear = Number(today().slice(0, 4));
  const filter = state.employeesFilter;
  if (query.has('filtre')) Object.assign(filter, { only: query.get('filtre'), search: '' });
  let users = [];
  const year = () => state.year || thisYear;
  const load = async () => {
    users = await api.get(`/admin/users?year=${year()}`);
  };
  await load();
  const inFilter = (u) => (filter.only.startsWith('equipe:') ? isStaff(u) && u.team === filter.only.slice(7) : FILTERS[filter.only][1](u));
  const drawFilter = () => {
    const teams = teamsOf(users);
    if (!FILTERS[filter.only] && !teams.includes(filter.only.replace(/^equipe:/, ''))) filter.only = '';
    const option = (value, label) => html`<option value="${value}" ${filter.only === value && html`selected`}>${label}</option>`;
    mount($('#only', root), html`${Object.entries(FILTERS).map(([k, [label]]) => option(k, label))}${teams.length > 0 && html`<optgroup label="Équipes">${teams.map((t) => option(`equipe:${t}`, t))}</optgroup>`}`);
  };

  mount(
    root,
    html`<header class="page-head"><h1>Salariés <small id="total"></small></h1><div class="actions">
        <button type="button" class="btn btn-ghost" id="invite">${icon('mail')}Inviter par e-mail</button>
        <button type="button" class="btn btn-primary" id="add">${icon('userAdd')}Ajouter un salarié</button></div></header>
      <section class="card"><div id="summary"></div>
        <div class="toolbar"><div class="input-wrap input-search">${icon('search')}<input type="search" id="search" value="${filter.search}" placeholder="Nom, équipe ou adresse" aria-label="Chercher un salarié"></div>
          <select id="only" aria-label="Afficher"></select>
          <span class="spacer"></span><label class="inline">Jours posés en <select id="year">${yearOptions(year(), thisYear)}</select></label></div>
        <div id="rows"></div></section>`
  );

  function drawSummary() {
    const staff = users.filter(isStaff);
    const missing = staff.filter((u) => !u.email).length;
    $('#total', root).textContent = `${staff.length} actifs`;
    mount($('#summary', root), missing ? alertBox('info', html`<p><strong>${count(missing, 'salarié')} sans adresse e-mail.</strong> Saisissez les adresses directement dans le tableau : elles s'enregistrent avec la touche Entrée.</p>`) : '');
  }

  function drawRows() {
    const q = fold(filter.search);
    const matches = (u) => !q || fold(`${u.last_name} ${u.first_name} ${u.last_name} ${u.username} ${u.email} ${u.team}`).includes(q);
    const list = users.filter((u) => inFilter(u) && matches(u));
    const outside = filter.only ? [] : users.filter((u) => u.active && !u.on_planning && matches(u));
    const table = (rows, { staff = true } = {}) =>
      html`<table class="table stackable employees"><thead><tr><th>${staff ? 'Salarié' : 'Compte'}</th><th>Adresse e-mail</th>${staff && html`<th class="num">CP pris</th><th class="num">CP à venir</th><th class="num">Autres absences</th><th class="num">En attente</th>`}<th></th></tr></thead><tbody>${rows.map((u) => {
        const t = totals(u);
        return html`<tr data-id="${u.id}" class="${!u.active && 'is-off'}"><td><button type="button" class="person" data-open><i class="avatar" aria-hidden="true">${initials(u)}</i><span><strong>${u.last_name} ${u.first_name}</strong><small class="muted">${u.username}${u.team && ` · ${u.team}`}${standing(u)}</small></span></button></td>
          <td data-label="E-mail"><span class="mail-cell"><input type="email" data-email value="${u.email || ''}" placeholder="Ajouter une adresse" aria-label="Adresse e-mail de ${fullName(u)}" autocomplete="off" spellcheck="false" class="${!u.email && 'is-missing'}"><i class="mail-state" aria-hidden="true"></i></span></td>
          ${staff && html`<td class="num" data-label="CP pris">${cell(t.cp)}</td><td class="num" data-label="CP à venir">${cell(t.next)}</td><td class="num" data-label="Autres absences">${cell(t.other)}</td><td class="num" data-label="En attente">${cell(t.pending)}</td>`}
          <td class="end"><button type="button" class="btn btn-ghost btn-sm" data-open>Ouvrir</button></td></tr>`;
      })}</tbody></table>`;
    mount(
      $('#rows', root),
      html`${list.length ? table(list) : !outside.length && html`<p class="muted">Aucun salarié ne correspond.</p>`}
        ${outside.length > 0 && html`<section class="outside"><h2>Accès à l'application seulement</h2><p class="muted">Ces comptes ne figurent ni dans le planning, ni dans la paie, ni dans le nombre de salariés.</p>${table(outside, { staff: false })}</section>`}`
    );
  }
  const redraw = () => {
    drawFilter();
    drawSummary();
    drawRows();
  };
  const reload = async () => {
    await load();
    redraw();
  };
  redraw();

  // ---------- Recherche et filtres ----------
  $('#search', root).addEventListener('input', debounce((e) => {
    filter.search = e.target.value;
    drawRows();
  }, 120));
  root.addEventListener('change', (e) => {
    if (e.target.id === 'only') {
      filter.only = e.target.value;
      drawRows();
    } else if (e.target.id === 'year') {
      state.year = Number(e.target.value);
      reload().catch((err) => toast(err.message, 'error'));
    }
  });

  // ---------- Adresses e-mail saisies dans le tableau ----------
  const userOf = (el) => users.find((u) => u.id === Number(el.closest('[data-id]').dataset.id));
  on(root, 'keydown', '[data-email]', (e, input) => {
    if (e.key === 'Escape') input.value = userOf(input).email || '';
    if (e.key === 'Enter') {
      // Entrée : enregistre et passe à la ligne suivante
      e.preventDefault();
      const all = [...root.querySelectorAll('[data-email]')];
      (all[all.indexOf(input) + 1] || input).focus();
      if (all.at(-1) === input) input.blur();
    }
  });
  on(root, 'focusout', '[data-email]', async (e, input) => {
    const user = userOf(input);
    const value = input.value.trim();
    input.value = value;
    if (value === (user.email || '')) return input.classList.remove('is-invalid');
    const mark = input.parentElement.querySelector('.mail-state');
    const show = (name, cls) => {
      mount(mark, icon(name));
      mark.className = `mail-state ${cls}`;
    };
    if (value && !input.checkValidity()) {
      input.classList.add('is-invalid');
      show('close', 'bad');
      return toast(`Adresse mal écrite pour ${fullName(user)}.`, 'error');
    }
    try {
      const r = await api.put(`/admin/users/${user.id}`, { email: value });
      Object.assign(user, r.user);
      input.classList.remove('is-invalid');
      input.classList.toggle('is-missing', !value);
      show('check', 'good');
      drawSummary();
      if (r.warning) toast(r.warning, 'info');
    } catch (err) {
      input.classList.add('is-invalid');
      show('close', 'bad');
      toast(err.message, 'error');
    }
  });

  // ---------- Fiche d'un salarié ----------
  const fields = (u) => html`
    <div class="dates"><div class="field"><label for="u-last">Nom</label><input id="u-last" name="last_name" value="${u?.last_name || ''}" required></div>
      <div class="field"><label for="u-first">Prénom</label><input id="u-first" name="first_name" value="${u?.first_name || ''}" required></div></div>
    <div class="field"><label for="u-email">Adresse e-mail</label><input id="u-email" name="email" type="email" value="${u?.email || ''}" placeholder="pour les notifications et la première connexion"></div>
    <div class="field"><label for="u-team">Équipe</label><input id="u-team" name="team" value="${u?.team || ''}" maxlength="40" list="u-teams" autocomplete="off" placeholder="exemple : TRAVAUX 5"><datalist id="u-teams">${teamsOf(users).map((t) => html`<option value="${t}"></option>`)}</datalist><p class="field-help">Si une autre personne de l'équipe est absente en même temps, une alerte s'affiche. La demande reste possible.</p></div>
    <div class="field"><label for="u-role">Accès</label><select id="u-role" name="role"><option value="employee">Salarié</option><option value="admin" ${u?.role === 'admin' && html`selected`}>Administrateur</option></select>${u?.role === 'admin' && html`<p class="field-help">${u.can_validate ? 'Valide les demandes de congés.' : 'Ne valide pas les demandes de congés.'} Ce choix se fait dans <a href="#/admin/parametres?section=conges">Paramètres</a>.</p>`}</div>
    <div class="dates"><div class="field"><label for="u-hire">Date d'entrée</label><input id="u-hire" name="hire_date" type="date" value="${u?.hire_date || ''}"></div>
      <div class="field"><label for="u-leave">Date de sortie</label><input id="u-leave" name="departure_date" type="date" value="${u?.departure_date || ''}"></div></div>
    <p class="field-help">À remplir au départ du salarié : il reste dans la saisie de paie de son dernier mois, et son compte se ferme le lendemain. Son historique est gardé.</p>
    <label class="check"><input type="checkbox" name="on_planning" ${(u ? u.on_planning : true) && html`checked`}> Affiché dans le planning et dans la saisie de paie</label>
    ${u && html`<label class="check"><input type="checkbox" name="active" ${u.active && html`checked`}> Compte actif</label>`}`;
  const read = (form) => ({ ...formValues(form), on_planning: form.on_planning.checked, ...(form.active ? { active: form.active.checked } : {}) });

  function showPassword(user, password, heading) {
    openDialog({
      title: heading,
      body: html`<p>Transmettez ces deux informations à ${fullName(user)}. Il faudra choisir un nouveau mot de passe à la première connexion.</p>
        <dl class="credentials"><dt>Identifiant</dt><dd>${user.username}</dd><dt>Mot de passe provisoire</dt><dd>${password}</dd></dl>
        <p class="muted small">Ce mot de passe ne sera plus affiché.</p>`,
      foot: html`<button type="button" class="btn btn-ghost" id="copy">Copier</button><button type="button" class="btn btn-primary" data-close>C'est noté</button>`,
    });
    $('#copy').addEventListener('click', async (e) => {
      try {
        await navigator.clipboard.writeText(`Identifiant : ${user.username}\nMot de passe provisoire : ${password}\n${location.origin}`);
        e.target.textContent = 'Copié';
      } catch {
        toast('Copie impossible : notez les informations.', 'error');
      }
    });
  }

  function openPanel(u) {
    const c = u.counters.byType;
    const shown = types().filter((t) => t.code === 'cp' || enabledTypes().includes(t) || c[t.code].taken + c[t.code].upcoming + c[t.code].pending > 0);
    const d = openDialog({
      title: fullName(u),
      kind: 'drawer',
      body: html`<div class="stack-lg">
        <p class="muted">${u.username}${u.role === 'admin' && ' · administrateur'} · ${u.last_login_at ? `dernière connexion le ${dateOfStamp(u.last_login_at)}` : 'jamais connecté'}</p>
        <div class="panel-actions"><button type="button" class="btn btn-ghost" data-do="absence" ${(!u.active || u.id === me().id) && html`disabled`}>${icon('add')}Saisir une absence</button><button type="button" class="btn btn-ghost" data-do="history">${icon('history')}Voir ses demandes</button></div>
        <section><h3>Jours posés en ${u.counters.year}</h3><table class="table mini"><thead><tr><th></th><th class="num">Pris</th><th class="num">À venir</th><th class="num">En attente</th></tr></thead><tbody>${shown.map((t) => html`<tr><td><span class="kind" style="--c:${t.color}">${t.label}</span></td><td class="num">${cell(c[t.code].taken)}</td><td class="num">${cell(c[t.code].upcoming)}</td><td class="num">${cell(c[t.code].pending)}</td></tr>`)}</tbody></table></section>
        <section><h3>Fiche</h3><form id="user-form" class="stack"><div id="user-message" aria-live="polite"></div>${fields(u)}<div><button type="submit" class="btn btn-primary">Enregistrer la fiche</button></div></form></section>
        <section><h3>Accès à l'application</h3><div class="stack">
          <p class="small">${u.email ? "Envoyez un lien par e-mail : la personne crée elle-même son mot de passe." : "Sans adresse e-mail, donnez un mot de passe provisoire de vive voix."}</p>
          <div class="panel-actions">${u.email && html`<button type="button" class="btn btn-ghost" data-do="invite" ${!u.active && html`disabled`}>${icon('send')}Envoyer le lien par e-mail</button>`}<button type="button" class="btn btn-ghost" data-do="password">${icon('key')}Mot de passe provisoire</button></div></div></section>
      </div>`,
    });
    const form = $('#user-form', d);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('button', form), async () => {
        const r = await api.put(`/admin/users/${u.id}`, read(form));
        d.close();
        toast(`Fiche de ${fullName(r.user)} enregistrée.`);
        if (r.warning) toast(r.warning, 'info');
        await reload();
      }, { onError: (err) => mount($('#user-message', d), alertBox('error', html`<p>${err.message}</p>`)) });
    });
    on(d, 'click', '[data-do]', async (e, b) => {
      const what = b.dataset.do;
      if (what === 'absence') {
        d.close();
        openAbsenceDialog({ employees: users, selected: [u.id], onDone: reload });
      } else if (what === 'history') {
        Object.assign(state.historyFilter, { status: '', user_id: String(u.id), year: '' });
        d.close();
        location.hash = '#/admin/demandes';
      } else if (what === 'invite') {
        await busy(b, async () => {
          const r = await api.post(`/admin/users/${u.id}/invite`);
          toast(`Lien envoyé à ${r.to}.`);
        });
      } else if (what === 'password') {
        const ok = await askConfirm({ title: `Créer un mot de passe provisoire pour ${fullName(u)} ?`, body: html`<p>Son mot de passe actuel ne fonctionnera plus.</p>`, confirmLabel: 'Créer le mot de passe' });
        if (!ok) return;
        await busy(b, async () => {
          const r = await api.post(`/admin/users/${u.id}/reset-password`);
          d.close();
          showPassword(u, r.temporaryPassword, 'Mot de passe provisoire');
          await reload();
        });
      }
    });
  }
  on(root, 'click', '[data-open]', (e, b) => openPanel(userOf(b)));

  // ---------- Ajout ----------
  $('#add', root).addEventListener('click', () => {
    const d = openDialog({
      title: 'Ajouter un salarié',
      body: html`<form id="new-user" class="stack"><div id="new-message" aria-live="polite"></div>${fields(null)}
        <details><summary>Choisir l'identifiant</summary><div class="field"><label for="u-name">Identifiant</label><input id="u-name" name="username" autocapitalize="none" placeholder="prenom.nom"><p class="field-help">Laissez vide : il sera créé à partir du prénom et du nom.</p></div></details></form>`,
      foot: html`<button type="button" class="btn btn-ghost" data-close>Retour</button><button type="submit" form="new-user" class="btn btn-primary">Créer le compte</button>`,
    });
    const form = $('#new-user', d);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('[form=new-user]', d), async () => {
        const r = await api.post('/admin/users', read(form));
        d.close();
        await reload();
        showPassword(r.user, r.temporaryPassword, `Compte de ${fullName(r.user)} créé`);
        if (r.warning) toast(r.warning, 'info');
      }, { onError: (err) => mount($('#new-message', d), alertBox('error', html`<p>${err.message}</p>`)) });
    });
  });

  // ---------- Invitations ----------
  $('#invite', root).addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const waiting = users.filter((u) => isStaff(u) && u.must_change_password);
    const ready = waiting.filter((u) => u.email);
    const without = waiting.length - ready.length;
    if (!ready.length) {
      return toast(without ? `${count(without, 'salarié')} jamais ${plural(without, 'connecté')}, mais sans adresse e-mail : complétez d'abord les adresses.` : 'Tous les salariés se sont déjà connectés.', 'info');
    }
    const ok = await askConfirm({
      title: `Inviter ${count(ready.length, 'salarié')} ?`,
      body: html`<p>${ready.length === 1 ? `${fullName(ready[0])} ne s'est jamais connecté et recevra un e-mail avec un lien, valable 48 heures, pour créer son mot de passe.` : 'Ces personnes ne se sont jamais connectées. Elles recevront un e-mail avec un lien, valable 48 heures, pour créer leur mot de passe.'}</p>${without > 0 && html`<p class="muted">${count(without, 'autre personne', 'autres personnes')} ne ${plural(without, 'recevra', 'recevront')} rien, faute d'adresse e-mail.</p>`}`,
      confirmLabel: 'Envoyer les invitations',
    });
    if (!ok) return;
    await busy(button, async () => {
      const r = await api.post('/admin/invite-all');
      followInvitations(r.queued.length);
    });
  });

  /** Suit l'envoi des invitations, qui partent une par une. */
  function followInvitations(total) {
    const d = openDialog({ title: 'Envoi des invitations', body: html`<div id="follow"></div>`, foot: html`<button type="button" class="btn btn-primary" data-close>Fermer</button>` });
    let timer;
    const tick = async () => {
      const { list } = await api.get(`/admin/emails?limit=${Math.min(300, total + 20)}`).catch(() => ({ list: [] }));
      const mine = list.filter((m) => m.kind === 'activate').slice(0, total);
      const sent = mine.filter((m) => m.status === 'sent').length;
      const errors = mine.filter((m) => m.last_error);
      if (!$('#follow', d)) return;
      mount(
        $('#follow', d),
        html`<p><strong>${sent} sur ${total}</strong> ${plural(sent, 'message envoyé', 'messages envoyés')}.</p><progress value="${sent}" max="${total}"></progress>
          ${errors.length > 0 && alertBox('error', html`<p>${errors[0].last_error}</p>`)}
          <p class="muted small">Vous pouvez fermer cette fenêtre : l'envoi continue. Le détail est dans Paramètres, onglet E-mails.</p>`
      );
      if (sent < total && !errors.length) timer = setTimeout(tick, 1500);
    };
    d.addEventListener('close', () => clearTimeout(timer));
    tick();
  }
}
