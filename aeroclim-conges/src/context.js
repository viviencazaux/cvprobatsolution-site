'use strict';

// Outils partagés par toutes les routes : paramètres, journal d'activité, notifications, valideurs.

const { fullName } = require('./lib/names');
const { renderMail } = require('./mail/templates');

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

  /** Adresse publique de l'application, sans barre oblique finale ('' si elle n'est pas configurée). */
  const appUrl = () => (settings.get('app_url') || config.appUrl || '').replace(/\/+$/, '');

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

  // ---------- Valideurs ----------
  /** Administrateurs pouvant valider les demandes d'une personne, dans l'ordre proposé par défaut. */
  function validatorsFor(user) {
    const preferred = [Number(settings.get('default_validator_id')), Number(settings.get('default_backup_validator_id'))];
    const rank = (a) => {
      const i = preferred.indexOf(a.id);
      return i === -1 ? preferred.length : i;
    };
    return q.admins
      .all()
      .filter((a) => a.id !== user.id)
      .sort((a, b) => rank(a) - rank(b) || a.last_name.localeCompare(b.last_name, 'fr'));
  }

  /** Valideurs concernés par une demande (tous les administrateurs pour les anciennes demandes sans valideur). */
  function requestValidators(request) {
    const ids = [request.validator_id, request.backup_validator_id].filter(Boolean);
    const list = ids.length ? ids.map((id) => q.userById.get(id)).filter((u) => u?.active) : q.admins.all();
    return list.filter((u) => u.id !== request.user_id);
  }

  return { db, mailer, queue, config, log, q, settings, audit, appUrl, notify, validatorsFor, requestValidators, fullName };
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
    hire_date: u.hire_date,
    on_planning: Boolean(u.on_planning),
    last_login_at: u.last_login_at,
  };
}

module.exports = { createContext, publicUser };
