'use strict';

// Outils partagés par toutes les routes : paramètres, journal d'activité, notifications, valideurs.

const { fullName } = require('./lib/names');
const { renderMail } = require('./mail/templates');
const { createPublicAddress } = require('./public-address');

function createContext({ db, mailer, queue, config = {}, log = console.log }) {
  const q = {
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    userByUsername: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE'),
    usersByEmail: db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND active = 1'),
    admins: db.prepare("SELECT * FROM users WHERE role = 'admin' AND active = 1 ORDER BY last_name, first_name"),
    requestById: db.prepare('SELECT * FROM leave_requests WHERE id = ?'),
    addNotification: db.prepare('INSERT INTO notifications (user_id, message, link) VALUES (?, ?, ?)'),
    addAudit: db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)'),
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    setSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
  };

  const settings = {
    get: (key) => q.getSetting.get(key)?.value || '',
    set: (key, value) => q.setSetting.run(key, String(value ?? '')),
  };

  const audit = (userId, action, details) => q.addAudit.run(userId, action, details ? JSON.stringify(details) : null);

  const address = createPublicAddress({ settings, config, onReady: announceAddress });
  const appUrl = address.current;

  /**
   * Prévient une personne dans l'application et par e-mail (si elle a une adresse).
   * @param {object} user
   * @param {{message: string, link: string, subject: string, mail: object}} n
   *   message : texte de la notification dans l'application
   *   mail    : contenu de l'e-mail (title, paragraphs, rows, buttonLabel, notes)
   */
  function notify(user, { message, link, subject, mail }) {
    q.addNotification.run(user.id, message, link || null);
    if (!user.email) return;
    const base = appUrl();
    const { buttonLabel, ...content } = mail;
    const { text, html } = renderMail({
      ...content,
      firstName: user.first_name,
      button: base && buttonLabel ? { label: buttonLabel, url: `${base}/${link || ''}` } : null,
    });
    queue?.enqueue({ userId: user.id, to: user.email, subject, text, html, kind: 'notification' });
  }

  /** Boîte d'envoi en quelques mots : prête ou non, son adresse si elle est connue, messages en attente ou en échec. */
  const mailState = () => ({ enabled: Boolean(mailer?.enabled), address: mailer?.publicSettings?.()?.user || '', ...(queue ? queue.stats() : {}) });

  /** L'application répond à son adresse définitive : les administrateurs l'apprennent. */
  function announceAddress(url) {
    log(`Adresse définitive en service : ${url}`);
    audit(null, 'address_ready', { url });
    for (const a of q.admins.all()) {
      notify(a, {
        message: `L'application est maintenant à son adresse définitive : ${url}. Les e-mails utilisent désormais cette adresse.`,
        link: '#/admin/parametres',
        subject: "L'application de congés est à son adresse définitive",
        mail: {
          title: "L'adresse définitive fonctionne",
          paragraphs: [`L'application de gestion des congés est maintenant à l'adresse ${url}. C'est celle à donner à tout le monde ; les e-mails l'utilisent dès maintenant.`],
          buttonLabel: "Ouvrir l'application",
        },
      });
    }
  }

  /** Prévient l'ancienne adresse d'un compte quand elle est remplacée : si ce n'est pas voulu, la personne peut réagir. */
  function warnOldAddress(user, newEmail) {
    const { text, html } = renderMail({
      title: 'Votre adresse e-mail a changé',
      firstName: user.first_name,
      paragraphs: [
        newEmail
          ? "Votre compte de l'application de gestion des congés AEROCLIM utilise maintenant une autre adresse e-mail. Les prochains messages n'arriveront plus ici."
          : "L'adresse e-mail de votre compte a été retirée de l'application de gestion des congés AEROCLIM. Vous ne recevrez plus de message ici.",
      ],
      notes: ["Si vous n'êtes pas à l'origine de ce changement, prévenez tout de suite l'administration AEROCLIM."],
    });
    queue?.enqueue({ userId: user.id, to: user.email, subject: 'Votre adresse e-mail a changé – AEROCLIM Congés', text, html, kind: 'notification' });
  }

  /** Annule les liens de mot de passe déjà envoyés à une personne (adresse corrigée, mot de passe changé…). */
  const revokeLinks = (userId) => db.prepare('DELETE FROM password_tokens WHERE user_id = ?').run(userId);

  // ---------- Valideurs ----------
  /**
   * Personnes à qui l'on adresse les demandes de quelqu'un, dans l'ordre proposé : les administrateurs qui valident les congés.
   * S'il n'en reste aucun d'autre que cette personne, tous les administrateurs : une demande n'est jamais bloquée.
   */
  function validatorsFor(user) {
    const preferred = [Number(settings.get('default_validator_id')), Number(settings.get('default_backup_validator_id'))];
    const rank = (a) => {
      const i = preferred.indexOf(a.id);
      return i === -1 ? preferred.length : i;
    };
    const others = q.admins.all().filter((a) => a.id !== user.id);
    const validators = others.filter((a) => a.can_validate);
    return (validators.length ? validators : others).sort((a, b) => rank(a) - rank(b) || a.last_name.localeCompare(b.last_name, 'fr'));
  }

  /** Valideurs présélectionnés pour une personne : le prioritaire, et le second si les Paramètres en prévoient un. */
  function defaultValidators(user) {
    const [primary = null, second = null] = validatorsFor(user);
    const noSecond = settings.get('default_validator_id') && !settings.get('default_backup_validator_id');
    return { primary, backup: noSecond ? null : second };
  }

  /**
   * Valideurs concernés par une demande : ceux qu'elle désigne, s'ils valident toujours les congés.
   * À défaut (ancienne demande, valideurs partis ou retirés), les valideurs habituels.
   */
  function requestValidators(request) {
    const possible = validatorsFor({ id: request.user_id });
    const chosen = [request.validator_id, request.backup_validator_id].map((id) => possible.find((a) => a.id === id)).filter(Boolean);
    return chosen.length ? chosen : possible;
  }

  return {
    db, mailer, queue, config, log, q, settings, audit, address, appUrl, mailState, notify, warnOldAddress, revokeLinks,
    validatorsFor, defaultValidators, requestValidators, fullName,
  };
}

/** Informations d'un compte transmises au navigateur (jamais l'empreinte du mot de passe). */
function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    first_name: u.first_name,
    last_name: u.last_name,
    email: u.email,
    role: u.role,
    active: Boolean(u.active),
    must_change_password: Boolean(u.must_change_password),
    weak_password: Boolean(u.weak_password),
    hire_date: u.hire_date,
    departure_date: u.departure_date,
    team: u.team,
    on_planning: Boolean(u.on_planning),
    can_validate: u.role === 'admin' && Boolean(u.can_validate),
    last_login_at: u.last_login_at,
  };
}

module.exports = { createContext, publicUser };
