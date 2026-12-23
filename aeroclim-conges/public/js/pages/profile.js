// Mon profil : adresse e-mail, mot de passe, appareils, installation sur le téléphone.

import { $, html, mount, formValues } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { dateOfStamp } from '../core/format.js';
import { fullName, initials, isAdmin, me, state } from '../core/state.js';
import { alertBox, busy, passwordField, toast } from '../core/ui.js';
import { checkSame, newPasswordFields, watchStrength } from './auth.js';

export const title = 'Mon profil';

export async function render(root) {
  const { user, otherSessions } = await api.get('/me');
  mount(
    root,
    html`<header class="page-head"><h1>Mon profil</h1></header>
      <div class="columns columns-even">
        <div class="stack-lg">
          <section class="card"><div class="identity"><i class="avatar avatar-lg" aria-hidden="true">${initials(user)}</i><div><h2>${fullName(user)}</h2><p class="muted">Identifiant : <strong>${user.username}</strong>${isAdmin() && ' · administrateur'}</p></div></div>
            <form id="email-form" class="stack"><div id="email-message" aria-live="polite">${!user.email && alertBox('info', html`<p>Ajoutez votre adresse pour recevoir les réponses par e-mail et pouvoir récupérer votre mot de passe.</p>`)}</div>
              <div class="field"><label for="email">Adresse e-mail</label><input id="email" name="email" type="email" value="${user.email || ''}" autocomplete="email" placeholder="prenom.nom@exemple.fr"></div>
              <div id="email-confirm"></div>
              <div><button class="btn btn-primary" type="submit">Enregistrer l'adresse</button></div></form></section>
          <section class="card"><h2>Sur votre téléphone</h2>
            <p>Ajoutez l'application à l'écran d'accueil : elle s'ouvre ensuite comme les autres.</p>
            <dl class="howto"><dt>iPhone (Safari)</dt><dd>Touchez <strong>Partager</strong>, puis <strong>Sur l'écran d'accueil</strong>.</dd><dt>Android (Chrome)</dt><dd>Touchez <strong>⋮</strong>, puis <strong>Ajouter à l'écran d'accueil</strong>.</dd></dl></section>
        </div>
        <div class="stack-lg">
          <section class="card"><h2>Changer mon mot de passe</h2><form id="password-form" class="stack"><div id="password-message" aria-live="polite"></div>
            <input type="text" name="username" value="${user.username}" autocomplete="username" hidden>
            ${passwordField({ id: 'current', name: 'current', label: 'Mot de passe actuel', autocomplete: 'current-password' })}
            ${newPasswordFields()}
            <div><button class="btn btn-primary" type="submit">Changer le mot de passe</button></div></form></section>
          <section class="card"><h2>Appareils connectés</h2>
            <p>${otherSessions ? `Votre compte est aussi ouvert sur ${otherSessions} autre${otherSessions > 1 ? 's' : ''} appareil${otherSessions > 1 ? 's' : ''} ou navigateur${otherSessions > 1 ? 's' : ''}.` : "Votre compte n'est ouvert que sur cet appareil."}${user.last_login_at && ` Dernière connexion le ${dateOfStamp(user.last_login_at)}.`}</p>
            ${otherSessions > 0 && html`<p><button type="button" class="btn btn-ghost" id="close-others">${icon('logout')}Déconnecter les autres appareils</button></p>`}</section>
        </div>
      </div>`
  );

  const say = (id, kind, text) => mount($(id, root), alertBox(kind, html`<p>${text}</p>`));
  const emailForm = $('#email-form', root);
  // Une nouvelle adresse se confirme avec le mot de passe : la case n'apparaît que si l'adresse change
  const askConfirmation = () => {
    const box = $('#email-confirm', root);
    const changed = emailForm.email.value.trim() !== (me().email || '');
    if (changed !== Boolean(box.firstElementChild)) mount(box, changed && passwordField({ id: 'email-password', name: 'password', label: 'Votre mot de passe, pour confirmer', autocomplete: 'current-password' }));
  };
  emailForm.email.addEventListener('input', askConfirmation);
  emailForm.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button[type=submit]', emailForm), async () => {
      const r = await api.patch('/me', formValues(emailForm));
      state.session.user = r.user;
      say('#email-message', 'ok', r.user.email ? 'Adresse enregistrée.' : 'Adresse supprimée.');
      askConfirmation();
    }, { onError: (err) => say('#email-message', 'error', err.message) });
  });
  const pwForm = $('#password-form', root);
  watchStrength($('#new-password', root), root);
  pwForm.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button[type=submit]', pwForm), async () => {
      checkSame(pwForm);
      await api.post('/me/password', formValues(pwForm));
      pwForm.reset();
      state.session.user.weak_password = false;
      say('#password-message', 'ok', 'Mot de passe changé. Les autres appareils ont été déconnectés.');
    }, { onError: (err) => say('#password-message', 'error', err.message) });
  });
  $('#close-others', root)?.addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      await api.post('/me/sessions/close-others');
      toast('Les autres appareils sont déconnectés.');
      await render(root);
    })
  );
}
