// Connexion, première connexion, mot de passe oublié.

import { $, html, mount, formValues } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { fold } from '../core/format.js';
import { state, me } from '../core/state.js';
import { alertBox, busy, passwordField, toast } from '../core/ui.js';
import { movedNote } from '../parts/bits.js';

const RULES = 'Au moins 8 caractères, avec une lettre et un chiffre.';

function layout(title, content) {
  document.title = `${title} – AEROCLIM Congés`;
  mount(
    $('#app'),
    html`<div class="auth">
      <div class="auth-snow" aria-hidden="true"></div>
      <main class="auth-main" id="main" tabindex="-1">
        <img class="auth-logo" src="/img/logo-aeroclim.webp" width="960" height="268" alt="AEROCLIM – Installation, maintenance, SAV">
        <section class="auth-card" aria-labelledby="auth-title"><h1 id="auth-title">${title}</h1>${content}</section>
      </main>
      <p class="auth-foot">Gestion des congés${state.session?.version && ` · version ${state.session.version}`}</p>
    </div>`
  );
}

const showError = (err) => {
  const box = $('#auth-message');
  mount(box, alertBox('error', html`<p>${err.message}</p>`));
};

/** Nom, prénom, nom de l'entreprise ou leurs combinaisons : le serveur les refuse, autant le dire pendant la saisie. */
function isGuessable(password) {
  const letters = (s) => fold(s).replace(/[^a-z]/g, '');
  const names = [me()?.first_name, me()?.last_name].filter(Boolean).map(letters);
  const company = 'aeroclim';
  return [company, ...names, names.join(''), [...names].reverse().join(''), ...names.flatMap((n) => [n + company, company + n])].includes(letters(password));
}

/** Indication de solidité pendant la saisie d'un nouveau mot de passe. */
function strengthOf(password) {
  if (!password) return null;
  if (password.length < 8 || !/\p{L}/u.test(password) || !/\d/.test(password)) return { level: 0, text: RULES };
  if (isGuessable(password)) return { level: 0, text: 'Trop facile à deviner : évitez votre nom et celui de l’entreprise.' };
  const variety = [/[a-zà-ÿ]/, /[A-ZÀ-Ý]/, /\d/, /[^\p{L}\d]/u].filter((r) => r.test(password)).length;
  return password.length >= 12 || (password.length >= 10 && variety >= 3) ? { level: 3, text: 'Solide.' } : { level: 2, text: 'Correct. Quelques caractères de plus le rendraient solide.' };
}
export function watchStrength(input, root = document) {
  const out = $('#strength', root);
  input.addEventListener('input', () => {
    const s = strengthOf(input.value);
    out.dataset.level = s ? s.level : '';
    $('span', out).textContent = s ? s.text : RULES;
  });
}
export const newPasswordFields = () => html`
  ${passwordField({ id: 'new-password', name: 'password', label: 'Nouveau mot de passe', autocomplete: 'new-password' })}
  <p class="strength" id="strength" data-level="" aria-live="polite"><i></i><i></i><i></i><span>${RULES}</span></p>
  ${passwordField({ id: 'new-password-2', name: 'confirm', label: 'Le même, pour vérifier', autocomplete: 'new-password' })}`;

export function checkSame(form) {
  if (form.password.value !== form.confirm.value) throw new Error('Les deux mots de passe ne sont pas identiques.');
}

// ---------- Connexion ----------
export function renderLogin(onDone, message = '') {
  layout(
    'Espace congés',
    html`<div id="auth-message" aria-live="polite">${message && alertBox('info', html`<p>${message}</p>`)}</div>
      ${movedNote()}
      <form id="login" class="stack">
        <div class="field"><label for="username">Identifiant ou adresse e-mail</label>
          <input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="prenom.nom" required></div>
        ${passwordField({ id: 'password', name: 'password', label: 'Mot de passe', autocomplete: 'current-password' })}
        <div class="auth-row"><label class="check"><input type="checkbox" name="remember" value="1"> Rester connecté</label><a class="link" href="#/mot-de-passe-oublie">Mot de passe oublié ?</a></div>
        <button class="btn btn-primary btn-lg" type="submit">Se connecter</button>
      </form>
      <div class="auth-new"><p>Première fois ici ?</p><a class="btn btn-ghost" href="#/premiere-connexion">Créer mon mot de passe</a></div>`
  );
  const form = $('#login');
  if (!matchMedia('(pointer: coarse)').matches) form.username.focus();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formValues(form);
    busy($('button[type=submit]', form), async () => {
      await api.post('/login', { ...v, remember: Boolean(v.remember) });
      await onDone();
    }, { onError: (err) => { showError(err); form.password.select(); } });
  });
}

// ---------- Mot de passe provisoire à remplacer ----------
export function renderFirstPassword(onDone) {
  layout(
    `Bienvenue ${me().first_name}`,
    html`<div id="auth-message" aria-live="polite"></div>
      <p class="auth-lead">Votre mot de passe actuel est provisoire. Choisissez le vôtre pour ouvrir l'application.</p>
      <form id="first" class="stack">
        <input type="text" name="username" value="${me().username}" autocomplete="username" hidden>
        ${newPasswordFields()}
        <button class="btn btn-primary btn-lg" type="submit">Enregistrer mon mot de passe</button>
      </form>
      <p class="auth-back"><button type="button" class="link" id="quit">Se déconnecter</button></p>`
  );
  const form = $('#first');
  watchStrength(form.password);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button[type=submit]', form), async () => {
      checkSame(form);
      await api.post('/me/password', formValues(form));
      toast('Mot de passe enregistré.');
      await onDone();
    }, { onError: showError });
  });
  $('#quit').addEventListener('click', async () => {
    await api.post('/logout').catch(() => {});
    await onDone();
  });
}

// ---------- Demande d'un lien par e-mail ----------
export function renderPublic(path, query, onDone) {
  if (path === '#/mot-de-passe') return renderSetPassword(query.get('token') || '', onDone);
  const first = path === '#/premiere-connexion';
  layout(
    first ? 'Première connexion' : 'Mot de passe oublié',
    html`<div id="auth-message" aria-live="polite"></div>
      <p class="auth-lead">${first
        ? "Indiquez l'adresse e-mail que vous avez donnée à l'administration. Vous recevrez un message pour la confirmer et créer votre mot de passe."
        : 'Indiquez votre adresse e-mail ou votre identifiant. Vous recevrez un message pour choisir un nouveau mot de passe.'}</p>
      <form id="ask" class="stack">
        <div class="field"><label for="login-id">${first ? 'Adresse e-mail' : 'Adresse e-mail ou identifiant'}</label>
          <input id="login-id" name="login" type="${first ? 'email' : 'text'}" autocomplete="${first ? 'email' : 'username'}" autocapitalize="none" spellcheck="false" required></div>
        <button class="btn btn-primary btn-lg" type="submit">${icon('send')}Recevoir le message</button>
      </form>
      <p class="auth-back"><a class="link" href="#/">Retour à la connexion</a></p>`
  );
  const form = $('#ask');
  form.login.focus();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const login = form.login.value.trim();
    busy($('button', form), async () => {
      await api.post('/password/request', { purpose: first ? 'activate' : 'reset', login });
      layout(
        'Regardez vos e-mails',
        html`${alertBox('ok', html`<p>Si <strong>${login}</strong> correspond à un compte, un message vient de partir. Ouvrez-le et suivez le lien, valable ${first ? '48 heures' : '1 heure'}.</p>`)}
          <p class="auth-lead">Rien reçu au bout de quelques minutes ? Regardez dans les courriers indésirables.${first && " Si votre adresse n'a pas été enregistrée, demandez à l'administration AEROCLIM de l'ajouter."}</p>
          <p class="auth-back"><a class="link" href="#/">Retour à la connexion</a></p>`
      );
    }, { onError: showError });
  });
}

// ---------- Choix du mot de passe depuis le lien reçu ----------
async function renderSetPassword(token, onDone) {
  let info;
  try {
    info = await api.post('/password/check', { token });
  } catch (err) {
    layout(
      'Ce lien ne fonctionne plus',
      html`${alertBox('warning', html`<p>${err.message}</p>`)}
        <div class="stack"><a class="btn btn-primary" href="#/premiere-connexion">Première connexion : nouveau lien</a><a class="btn btn-ghost" href="#/mot-de-passe-oublie">Mot de passe oublié : nouveau lien</a></div>
        <p class="auth-back"><a class="link" href="#/">Retour à la connexion</a></p>`
    );
    return;
  }
  const first = info.purpose === 'activate';
  layout(
    first ? `Bienvenue ${info.first_name}` : 'Nouveau mot de passe',
    html`<div id="auth-message" aria-live="polite"></div>
      <p class="auth-lead">${first ? 'Votre adresse e-mail est confirmée. Choisissez maintenant votre mot de passe.' : `${info.first_name}, choisissez votre nouveau mot de passe.`} Votre identifiant est <strong>${info.username}</strong>.</p>
      <form id="set" class="stack">
        <input type="text" name="username" value="${info.username}" autocomplete="username" hidden>
        ${newPasswordFields()}
        <label class="check"><input type="checkbox" name="remember" value="1"> Rester connecté sur cet appareil</label>
        <button class="btn btn-primary btn-lg" type="submit">${first ? 'Créer mon mot de passe' : 'Enregistrer'}</button>
      </form>`
  );
  const form = $('#set');
  watchStrength(form.password);
  form.password.focus();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button[type=submit]', form), async () => {
      checkSame(form);
      await api.post('/password/reset', { token, password: form.password.value, remember: form.remember.checked });
      history.replaceState(null, '', '#/');
      toast(first ? 'Votre accès est prêt.' : 'Mot de passe modifié.');
      await onDone();
    }, { onError: showError });
  });
}
