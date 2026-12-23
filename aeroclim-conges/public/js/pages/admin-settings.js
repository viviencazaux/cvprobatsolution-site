// Paramètres : état de l'application, e-mails, congés et valideurs, journal d'activité.

import { $, $$, html, mount, on } from '../core/dom.js';
import { api, download, refreshSession } from '../core/api.js';
import { icon } from '../core/icons.js';
import { ago, count, dateOfStamp, dateShort, dateTime, daysBetween, plural, today } from '../core/format.js';
import { me } from '../core/state.js';
import { alertBox, askConfirm, busy, toast } from '../core/ui.js';
import { keepDistinct } from '../parts/bits.js';
import { updateShell } from '../parts/shell.js';

export const title = 'Paramètres';

const SECTIONS = { etat: 'Vue d’ensemble', emails: 'E-mails', conges: 'Congés et valideurs', journal: 'Journal' };
const PRESETS = {
  gmail: { label: 'Gmail', host: 'smtp.gmail.com', port: 465, secure: true, help: 'Le mot de passe habituel ne fonctionne pas : créez un « mot de passe d’application » (16 lettres) dans les réglages de sécurité du compte Google, après avoir activé la validation en deux étapes.' },
  ovh: { label: 'Adresse e-mail OVH', host: 'ssl0.ovh.net', port: 465, secure: true, help: 'Utilisez l’adresse complète et le mot de passe de la boîte.' },
  other: { label: 'Autre fournisseur', host: '', port: 587, secure: false, help: 'Demandez à votre fournisseur le serveur d’envoi (SMTP), le port et le type de sécurité.' },
};
const isGmail = (address) => /@(gmail|googlemail)\.com$/i.test(address.trim());

export async function render(root, { query }) {
  const section = SECTIONS[query.get('section')] ? query.get('section') : 'etat';
  mount(
    root,
    html`<header class="page-head"><h1>Paramètres</h1></header>
      <nav class="tabs" aria-label="Rubriques">${Object.entries(SECTIONS).map(([k, l]) => html`<a href="#/admin/parametres?section=${k}" ${k === section && html`aria-current="page"`}>${l}</a>`)}</nav>
      <div id="section"></div>`
  );
  // Sur téléphone, la rubrique ouverte reste visible dans le bandeau
  requestAnimationFrame(() => {
    const tab = $('.tabs [aria-current]', root);
    if (tab) tab.parentElement.scrollLeft = tab.offsetLeft - (tab.parentElement.clientWidth - tab.offsetWidth) / 2;
  });
  await { etat: overview, emails, conges: leaves, journal }[section]($('#section', root));
}

const say = (box, kind, text) => mount(box, alertBox(kind, html`<p>${text}</p>`));

// ---------- Vue d'ensemble ----------
const isOnline = (s) => /^https:/.test(s.appUrl);
/** Une ligne de l'état : `ok` vrai (en ordre), faux (à faire) ou null (pour information). */
const item = (ok, heading, text, action = '') => html`<li class="state-${ok === true ? 'ok' : ok === null ? 'info' : 'todo'}">${icon(ok === true ? 'ok' : ok === null ? 'info' : 'warning')}<div><h3>${heading}</h3><p>${text}</p></div>${action && html`<div class="state-action">${action}</div>`}</li>`;

/** Sur le serveur, l'adresse est fixée à l'installation ; sur un poste, elle se saisit ici. */
function addressItem({ appUrl, address }) {
  const heading = "Adresse de l'application";
  if (address.waiting) {
    const [host, ip] = [address.final, address.provisional].map((url) => new URL(url).hostname);
    return item(null, heading, html`Provisoire pour le moment : <strong>${address.provisional}</strong><br>Elle deviendra <strong>${address.final}</strong> toute seule, dès que la personne qui gère le nom de domaine aura ajouté cet enregistrement : type <strong>A</strong>, sous-domaine <strong>${host.split('.').slice(0, -2).join('.') || host}</strong>, cible <strong>${ip}</strong>.`, html`<button type="button" class="btn btn-ghost btn-sm" id="check-url">${icon('refresh')}Vérifier maintenant</button>`);
  }
  if (address.fixed) return item(true, heading, html`Les e-mails renvoient vers <strong>${appUrl}</strong>.`);
  return item(isOnline({ appUrl }), heading, appUrl ? html`Les e-mails renvoient vers <strong>${appUrl}</strong>${!isOnline({ appUrl }) && ', une adresse qui ne fonctionne que sur ce poste ou dans vos locaux'}.` : "Pas encore indiquée. Les liens des e-mails en ont besoin dès que l'application est en ligne.", html`<button type="button" class="btn btn-ghost btn-sm" id="edit-url">${appUrl ? 'Modifier' : 'Indiquer'}</button>`);
}

/** Les copies du jour restent sur le serveur : il en faut une ailleurs de temps en temps. */
function backupItem(s) {
  const { count: copies, last, lastDownload } = s.backups;
  const downloadedOn = lastDownload && lastDownload.slice(0, 10);
  const late = isOnline(s) && (!downloadedOn || daysBetween(downloadedOn, today()) > 35);
  const text = !copies
    ? 'Aucune sauvegarde pour le moment.'
    : html`Une copie par jour, gardée 30 jours${isOnline(s) && ' sur le serveur'}. La dernière date du ${dateShort(last)}.${late ? html`<br><strong>Téléchargez-en une chaque mois</strong> et gardez-la ailleurs : c'est elle qui servirait si le serveur tombait en panne.${downloadedOn && ` Dernier téléchargement : ${dateOfStamp(lastDownload)}.`}` : downloadedOn && ` Dernier téléchargement : ${dateOfStamp(lastDownload)}.`}`;
  return item(copies > 0 && !late, 'Sauvegardes', text, html`<button type="button" class="btn btn-ghost btn-sm" id="backup">${icon('download')}Télécharger une copie</button>`);
}

async function overview(el) {
  const s = await api.get('/admin/status');
  const problem = s.mail.failed + (s.mail.lastError ? s.mail.queued : 0);
  mount(
    el,
    html`<section class="card"><h2>L'application est-elle prête ?</h2><ul class="states">
        ${item(s.mail.enabled && !problem, "Boîte d'envoi", !s.mail.enabled ? `Aucun e-mail ne part pour le moment${s.mail.address ? ` : il manque le mot de passe de ${s.mail.address}` : ''}.` : problem ? `${count(problem, 'message')} en échec. ${s.mail.lastError || ''}` : s.mail.lastSentAt ? `Dernier message parti ${ago(s.mail.lastSentAt)}.` : 'Réglée. Faites un envoi de test pour vérifier.', html`<a class="btn btn-ghost btn-sm" href="#/admin/parametres?section=emails">Régler</a>`)}
        ${addressItem(s)}
        ${item(s.users.withEmail === s.users.active, 'Adresses des salariés', `${s.users.withEmail} sur ${s.users.active} ont une adresse e-mail.`, s.users.withEmail < s.users.active && html`<a class="btn btn-ghost btn-sm" href="#/admin/salaries?filtre=sans-email">Compléter</a>`)}
        ${item(s.users.connected === s.users.active ? true : null, 'Premières connexions', `${s.users.connected} sur ${s.users.active} ${plural(s.users.connected, 'a', 'ont')} choisi ${plural(s.users.connected, 'son', 'leur')} mot de passe.`, s.users.connected < s.users.active && html`<a class="btn btn-ghost btn-sm" href="#/admin/salaries?filtre=jamais-connectes">Inviter</a>`)}
        ${s.credentialsFile && item(false, 'Fichier des mots de passe provisoires', "« identifiants-initiaux.csv » est encore dans le dossier de l'application. Supprimez-le une fois les accès transmis.", html`<button type="button" class="btn btn-ghost btn-sm" id="drop-file">Supprimer</button>`)}
        ${backupItem(s)}
      </ul>
      ${!s.address.fixed && html`<form id="url-form" class="stack inset" hidden><div id="url-message"></div><div class="field"><label for="app-url">Adresse de l'application</label><input id="app-url" name="appUrl" type="url" value="${s.appUrl}" placeholder="https://conges.aeroclim.fr"><p class="field-help">Celle que les salariés tapent dans leur navigateur. Laissez vide tant que l'application n'est pas en ligne.</p></div><div><button type="submit" class="btn btn-primary">Enregistrer l'adresse</button></div></form>`}
      <p class="card-foot">Version ${s.version}${s.https && ' · connexion sécurisée (HTTPS)'}</p></section>`
  );
  $('#check-url', el)?.addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const { ready, address } = await api.post('/admin/address/check');
      if (ready) toast(`L'application est maintenant à l'adresse ${address.final}.`);
      else toast(`${address.final} ne répond pas encore. La prise en compte peut demander quelques heures après l'ajout de l'enregistrement.`, 'info');
      if (ready) await refreshSession();
      await overview(el);
    })
  );
  $('#edit-url', el)?.addEventListener('click', () => {
    $('#url-form', el).hidden = false;
    $('#app-url', el).focus();
  });
  $('#url-form', el)?.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => {
      await api.put('/admin/settings', { appUrl: $('#app-url', el).value });
      toast('Adresse enregistrée.');
      await overview(el);
    }, { onError: (err) => say($('#url-message', el), 'error', err.message) });
  });
  $('#backup', el).addEventListener('click', () => {
    download('/admin/backup');
    toast('Gardez ce fichier en lieu sûr : il contient les données de tous les salariés.', 'info');
    setTimeout(() => el.isConnected && overview(el).catch(() => {}), 1500);
  });
  $('#drop-file', el)?.addEventListener('click', async () => {
    const ok = await askConfirm({ title: 'Supprimer le fichier des mots de passe provisoires ?', body: html`<p>Les comptes ne changent pas. Vous pourrez toujours créer un nouveau mot de passe provisoire depuis la fiche d'un salarié.</p>`, confirmLabel: 'Supprimer le fichier', danger: true });
    if (!ok) return;
    await api.del('/admin/credentials-file');
    toast('Fichier supprimé.');
    await overview(el);
  });
}

// ---------- E-mails ----------
const MAIL_STATUS = { sent: ['tag-approved', 'Envoyé'], queued: ['tag-pending', 'En attente'], failed: ['tag-refused', 'Échec'], skipped: ['tag-cancelled', 'Non envoyé'] };

async function emails(el) {
  const [state, log] = await Promise.all([api.get('/admin/mail-settings'), api.get('/admin/emails?limit=60')]);
  const s = state.settings || {};
  const preset = !s.host ? 'gmail' : Object.keys(PRESETS).find((k) => PRESETS[k].host === s.host) || 'other';
  const p = s.host ? s : PRESETS[preset];
  mount(
    el,
    html`<div class="columns columns-even"><section class="card"><h2>Boîte qui envoie les notifications</h2>
        ${state.enabled ? alertBox('ok', html`<p>Les messages partent de <strong>${s.user || s.host}</strong>, par le serveur ${s.host} (port ${s.port}).</p>`) : alertBox('warning', s.user ? html`<p>L'adresse d'envoi est <strong>${s.user}</strong>. Il manque son mot de passe : saisissez-le ci-dessous, enregistrez, puis faites un test.</p>` : html`<p>Aucun e-mail ne part pour le moment. Indiquez la boîte à utiliser, enregistrez, puis faites un test.</p>`)}
        <form id="mail-form" class="stack"><div id="mail-message" aria-live="polite"></div>
          <div class="field"><label for="m-preset">Fournisseur</label><select id="m-preset">${Object.entries(PRESETS).map(([k, x]) => html`<option value="${k}" ${k === preset && html`selected`}>${x.label}</option>`)}</select></div>
          <div class="field"><label for="m-user">Adresse de la boîte</label><input id="m-user" name="user" type="email" value="${s.user || ''}" placeholder="conges@exemple.fr" autocomplete="off" required></div>
          <div class="field"><label for="m-pass">Mot de passe de la boîte</label><input id="m-pass" name="password" type="password" autocomplete="new-password" placeholder="${s.hasPassword ? 'Inchangé si vous laissez vide' : ''}" ${!s.hasPassword && html`required`}><p class="field-help" id="m-help">${PRESETS[preset].help}</p></div>
          <details ${preset === 'other' && html`open`}><summary>Réglages avancés</summary><div class="stack inset">
            <div class="dates"><div class="field"><label for="m-host">Serveur d'envoi (SMTP)</label><input id="m-host" name="host" value="${p.host || ''}" required></div><div class="field"><label for="m-port">Port</label><input id="m-port" name="port" type="number" value="${p.port || 587}" required></div></div>
            <label class="check"><input type="checkbox" id="m-secure" ${p.secure && html`checked`}> Connexion SSL (port 465). À décocher pour le port 587.</label>
            <div class="field"><label for="m-from">Nom de l'expéditeur <small>facultatif</small></label><input id="m-from" name="from" value="${s.from || ''}" placeholder="AEROCLIM Congés <conges@exemple.fr>"></div></div></details>
          <div class="panel-actions"><button type="submit" class="btn btn-primary">Enregistrer</button>${state.source === 'app' && html`<button type="button" class="btn btn-ghost" id="mail-clear">Effacer ces réglages</button>`}</div></form></section>
      <section class="card"><h2>Vérifier l'envoi</h2><p>Envoyez-vous un message pour vérifier que tout fonctionne. En cas d'échec, la cause s'affiche ici.</p>
        <form id="test-form" class="stack"><div class="field"><label for="m-to">Envoyer le test à</label><input id="m-to" type="email" value="${me().email || ''}" required></div><div><button type="submit" class="btn btn-yellow">${icon('send')}Envoyer un e-mail de test</button></div><div id="test-message" aria-live="polite"></div></form></section></div>
      <section class="card" aria-labelledby="log-title"><header class="card-head"><h2 id="log-title">Derniers messages</h2>${log.stats.failed > 0 && html`<button type="button" class="btn btn-ghost btn-sm" id="retry-all">${icon('refresh')}Renvoyer les messages en échec</button>`}</header>
        ${log.list.length
          ? html`<table class="table stackable"><thead><tr><th>Date</th><th>Destinataire</th><th>Objet</th><th>État</th></tr></thead><tbody>${log.list.map((m) => html`<tr><td class="nowrap">${dateTime(m.created_at)}</td><td>${m.first_name && html`${m.first_name} ${m.last_name}<br>`}<span class="muted small">${m.to_email}</span></td><td>${m.subject}</td><td><span class="tag ${MAIL_STATUS[m.status][0]}">${MAIL_STATUS[m.status][1]}</span>${m.last_error && html`<small class="muted block-sm">${m.last_error}</small>`}</td></tr>`)}</tbody></table>`
          : html`<p class="muted">Aucun message envoyé pour le moment.</p>`}</section>`
  );

  const form = $('#mail-form', el);
  const select = $('#m-preset', el);
  // Le mot de passe enregistré ne vaut que pour la boîte et le serveur en place : tout changement le redemande
  const askPassword = () => {
    const gmail = isGmail(form.user.value) ? PRESETS.gmail : null;
    const now = [gmail?.host || form.host.value.trim(), String(gmail?.port || form.port.value), gmail?.secure ?? $('#m-secure', el).checked, form.user.value.trim()];
    const same = s.hasPassword && String(now) === String([s.host, String(s.port), s.secure, s.user]);
    form.password.required = !same;
    form.password.placeholder = same ? 'Inchangé si vous laissez vide' : s.hasPassword ? 'À saisir pour cette nouvelle boîte' : '';
  };
  const applyPreset = () => {
    const x = PRESETS[select.value];
    $('#m-help', el).textContent = x.help;
    if (select.value === 'other') return ($('details', form).open = true);
    form.host.value = x.host;
    form.port.value = x.port;
    $('#m-secure', el).checked = x.secure;
    askPassword();
  };
  select.addEventListener('change', applyPreset);
  // Une adresse Gmail ne peut partir que par Gmail
  form.user.addEventListener('input', () => {
    if (isGmail(form.user.value) && select.value !== 'gmail') {
      select.value = 'gmail';
      applyPreset();
    }
  });
  form.addEventListener('input', askPassword);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button[type=submit]', form), async () => {
      await api.put('/admin/mail-settings', { host: form.host.value, port: Number(form.port.value), secure: $('#m-secure', el).checked, user: form.user.value, password: form.password.value, from: form.from.value });
      toast('Réglages enregistrés. Faites maintenant un test.');
      await refreshSession();
      await emails(el);
      $('#m-to', el).focus();
    }, { onError: (err) => say($('#mail-message', el), 'error', err.message) });
  });
  $('#mail-clear', el)?.addEventListener('click', async () => {
    const ok = await askConfirm({ title: "Effacer les réglages d'envoi ?", body: html`<p>Plus aucun e-mail ne partira tant qu'une boîte ne sera pas indiquée.</p>`, confirmLabel: 'Effacer', danger: true });
    if (!ok) return;
    await api.del('/admin/mail-settings');
    await emails(el);
  });
  $('#test-form', el).addEventListener('submit', (e) => {
    e.preventDefault();
    const out = $('#test-message', el);
    say(out, 'info', 'Envoi en cours, jusqu’à une vingtaine de secondes…');
    busy($('button', e.target), async () => {
      const r = await api.post('/admin/test-email', { to: $('#m-to', el).value });
      say(out, 'ok', `Message envoyé à ${r.to}. Vérifiez la boîte de réception, et les courriers indésirables.`);
    }, { onError: (err) => say(out, 'error', err.message) });
  });
  $('#retry-all', el)?.addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const r = await api.post('/admin/emails/retry');
      toast(r.requeued ? `${count(r.requeued, 'message')} de nouveau en cours d'envoi.` : "Ces messages ne peuvent plus être renvoyés : leurs liens ont expiré.", r.requeued ? 'ok' : 'info');
      setTimeout(() => emails(el), 1500);
    })
  );
}

// ---------- Congés et valideurs ----------
async function leaves(el) {
  const s = await api.get('/admin/settings');
  mount(
    el,
    html`<div class="columns columns-even"><section class="card"><h2 id="who">Qui valide les demandes ?</h2><p>Les administrateurs cochés sont proposés aux salariés et prévenus des demandes.</p>
        <form id="validators" class="stack"><div class="message" aria-live="polite"></div>
          <div class="checks" role="group" aria-labelledby="who">${s.admins.map((a) => html`<label class="check"><input type="checkbox" name="validator" value="${a.id}" ${a.canValidate && html`checked`}> <span><strong>${a.name}</strong><br>${a.email ? html`<span class="muted small">${a.email}</span>` : html`<span class="small bad">Pas d'adresse e-mail : ne reçoit aucun message</span>`}</span></label>`)}</div>
          <div class="field"><label for="v-first">Valideur prioritaire</label><select id="v-first" name="defaultValidator"></select></div>
          <div class="field"><label for="v-second">Second valideur</label><select id="v-second" name="defaultBackup"></select><p class="field-help">Ces deux choix sont présélectionnés dans « Nouvelle demande ». Le salarié peut les changer.</p></div>
          <div><button type="submit" class="btn btn-primary">Enregistrer</button></div></form>
        <p class="card-foot">Une personne décochée garde tous ses accès d'administrateur. Pour ajouter un administrateur ou changer une adresse, passez par <a href="#/admin/salaries">Salariés</a>.</p></section>
      <section class="card"><h2>Décompte et types d'absence</h2>
        <form id="leave" class="stack"><div class="message" aria-live="polite"></div>
          <div class="field"><label for="l-mode">Les congés payés sont comptés</label><select id="l-mode" name="cpDayMode"><option value="ouvrables" ${s.cpDayMode === 'ouvrables' && html`selected`}>en jours ouvrables, du lundi au samedi (caisse du BTP)</option><option value="ouvres" ${s.cpDayMode === 'ouvres' && html`selected`}>en jours ouvrés, du lundi au vendredi</option></select>
            <p class="field-help">S'applique aux nouvelles demandes. Les autres absences sont toujours comptées du lundi au vendredi.</p></div>
          <fieldset class="block"><legend>Types proposés aux salariés</legend><div class="checks">${s.leaveTypes.map((t) => html`<label class="check"><input type="checkbox" name="type" value="${t.code}" ${s.enabledTypes.includes(t.code) && html`checked`} ${t.code === 'cp' && html`disabled`}> ${t.label}</label>`)}</div></fieldset>
          <div><button type="submit" class="btn btn-primary">Enregistrer</button></div></form>
        <p class="card-foot">Les droits à congés payés sont calculés et versés par la caisse des congés du BTP (CIBTP) : l'application ne tient pas de solde.</p></section></div>`
  );
  const { defaultValidator: first, defaultBackup: second } = $('#validators', el);
  let alone = !s.defaultBackup && s.admins.filter((a) => a.canValidate).length > 1; // « Personne d'autre » choisi exprès
  /** Les menus ne proposent que les personnes cochées. Une personne décochée laisse sa place à la suivante. */
  const drawChoices = (primary, backup) => {
    const ticked = s.admins.filter((a) => $(`[name=validator][value="${a.id}"]`, el).checked);
    const fill = (select, chosen, none) => mount(select, html`${none && html`<option value="">${none}</option>`}${ticked.map((a) => html`<option value="${a.id}" ${a.id === chosen && html`selected`}>${a.name}</option>`)}`);
    const has = (id) => ticked.some((a) => a.id === id);
    const top = has(primary) ? primary : has(backup) ? backup : ticked[0]?.id;
    fill(first, top, !ticked.length && 'Cochez au moins une personne');
    fill(second, alone ? null : has(backup) && backup !== top ? backup : ticked.find((a) => a.id !== top)?.id, "Personne d'autre");
    keepDistinct(first, second);
  };
  drawChoices(s.defaultValidator, s.defaultBackup);
  first.addEventListener('change', () => keepDistinct(first, second));
  second.addEventListener('change', () => (alone = !second.value));
  on(el, 'change', '[name=validator]', () => drawChoices(Number(first.value), Number(second.value)));
  const wire = (selector, read) => {
    const form = $(selector, el);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('button', form), async () => {
        await api.put('/admin/settings', read(form));
        await refreshSession();
        updateShell('#/admin/parametres');
        say($('.message', form), 'ok', 'Enregistré.');
      }, { onError: (err) => say($('.message', form), 'error', err.message) });
    });
  };
  wire('#validators', (f) => ({ validators: $$('[name=validator]:checked', f).map((i) => Number(i.value)), defaultValidator: f.defaultValidator.value, defaultBackup: f.defaultBackup.value }));
  wire('#leave', (f) => ({ cpDayMode: f.cpDayMode.value, disabledTypes: $$('[name=type]:not(:checked)', f).map((i) => i.value) }));
}

// ---------- Journal ----------
async function journal(el) {
  const rows = await api.get('/admin/audit?limit=200');
  mount(
    el,
    html`<section class="card"><h2>Ce qui s'est passé</h2><p class="muted">Les 200 dernières actions, de la plus récente à la plus ancienne.</p>
      <table class="table stackable journal"><thead><tr><th>Date</th><th>Qui</th><th>Action</th></tr></thead><tbody>${rows.map((r) => html`<tr><td class="nowrap">${dateTime(r.created_at)}</td><td class="strong">${r.name || 'Application'}</td><td>${r.label}${r.subject && html` <span class="muted">– ${r.subject}</span>`}</td></tr>`)}</tbody></table></section>`
  );
}
