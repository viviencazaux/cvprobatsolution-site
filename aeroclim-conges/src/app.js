'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');

const cal = require('./calendar');
const bal = require('./balances');
const { transaction } = require('./db');
const { makeUsername, generatePassword, titleCase } = require('./seed');
const payroll = require('./payroll');

const SESSION_COOKIE = 'aeroclim_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 heures
const STATUS_LABELS = { pending: 'en attente', approved: 'acceptée', refused: 'refusée', cancelled: 'annulée' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};

function frDate(str) {
  return str ? `${str.slice(8, 10)}/${str.slice(5, 7)}/${str.slice(0, 4)}` : '';
}

function describeRequest(r) {
  const type = bal.LEAVE_TYPE_MAP[r.type]?.label || r.type;
  const start = frDate(r.start_date) + (r.start_period === 'pm' ? ' (après-midi)' : '');
  const end = frDate(r.end_date) + (r.end_period === 'am' ? ' (matin)' : '');
  const period = r.start_date === r.end_date && r.start_period === r.end_period ? `le ${start}` : `du ${start} au ${end}`;
  return `${type} ${period} – ${r.days} jour${r.days > 1 ? 's' : ''}`;
}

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
    cp_days_per_year: u.cp_days_per_year,
    rtt_days_per_year: u.rtt_days_per_year,
  };
}

function cookieValue(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1 && part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function createApp({ db, mailer, secureCookies = false, appUrl = '', publicDir = path.join(__dirname, '..', 'public') }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          styleSrc: ["'self'"],
          styleSrcAttr: ["'unsafe-inline'"],
          scriptSrc: ["'self'"],
          upgradeInsecureRequests: null, // l'application doit aussi fonctionner en HTTP en local
        },
      },
    })
  );
  app.use(express.json({ limit: '100kb' }));

  // ---------- Requêtes SQL fréquentes ----------
  const q = {
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    userByUsername: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE'),
    admins: db.prepare("SELECT * FROM users WHERE role = 'admin' AND active = 1"),
    requestById: db.prepare('SELECT * FROM leave_requests WHERE id = ?'),
    addNotif: db.prepare('INSERT INTO notifications (user_id, message, link) VALUES (?, ?, ?)'),
    audit: db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)'),
  };

  // ---------- Paramètres généraux (table settings) ----------
  const getSetting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '';
  const setSetting = (key, value) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(value ?? ''));

  function notify(user, message, link, emailSubject) {
    q.addNotif.run(user.id, message, link || null);
    if (user.email && mailer) {
      const base = getSetting('app_url') || appUrl;
      const url = base ? `\n\nAccéder à l'application : ${base}/${link || ''}` : '';
      mailer.send(user.email, emailSubject || 'AEROCLIM Congés', `Bonjour ${user.first_name},\n\n${message}${url}\n\nAEROCLIM – Gestion des congés`);
    }
  }

  function audit(userId, action, details) {
    q.audit.run(userId, action, details ? JSON.stringify(details) : null);
  }

  // ---------- Valideurs ----------
  // Ordre de préférence par défaut : Elodie Cordonnier en priorité, Marco Morera en second.
  const DEFAULT_VALIDATORS = ['elodie.cordonnier', 'marco.morera'];
  const fullName = (u) => (u ? `${u.first_name} ${u.last_name}` : '');

  function validatorsFor(user) {
    const list = q.admins.all().filter((a) => a.id !== user.id);
    // Ordre : valideurs choisis dans les Paramètres, sinon Elodie puis Marco
    const configured = [getSetting('default_validator_id'), getSetting('default_backup_validator_id')].map(Number);
    const rank = (a) => {
      const c = configured.indexOf(a.id);
      if (c !== -1 && a.id) return c;
      const i = DEFAULT_VALIDATORS.indexOf(a.username);
      return i === -1 ? 99 : 10 + i;
    };
    list.sort((a, b) => rank(a) - rank(b) || a.last_name.localeCompare(b.last_name));
    return list;
  }

  function resolveValidators(user, body) {
    const list = validatorsFor(user);
    if (!list.length) fail(400, 'Aucun administrateur disponible pour valider la demande.');
    const byId = (id) => list.find((a) => a.id === Number(id));
    const primary = body?.validator_id ? byId(body.validator_id) : list[0];
    if (!primary) fail(400, 'Valideur prioritaire invalide.');
    let backup = null;
    if (body?.backup_validator_id) {
      backup = byId(body.backup_validator_id);
      if (!backup) fail(400, 'Second valideur invalide.');
    } else if (body?.backup_validator_id === undefined) {
      backup = list.find((a) => a.id !== primary.id) || null;
    }
    if (backup && backup.id === primary.id) fail(400, 'Choisissez deux valideurs différents.');
    return { primary, backup };
  }

  // Valideurs concernés par une demande (tous les admins pour les anciennes demandes sans valideur).
  function requestValidators(r) {
    const ids = [r.validator_id, r.backup_validator_id].filter(Boolean);
    const list = ids.length ? ids.map((id) => q.userById.get(id)).filter((u) => u && u.active) : q.admins.all();
    return list.filter((u) => u.id !== r.user_id);
  }

  // ---------- Sessions ----------
  function createSession(res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, Date.now() + SESSION_TTL_MS);
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: secureCookies, maxAge: SESSION_TTL_MS, path: '/' });
  }

  app.use((req, _res, next) => {
    const token = cookieValue(req, SESSION_COOKIE);
    if (token) {
      const session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
      if (session && session.expires_at > Date.now()) {
        const user = q.userById.get(session.user_id);
        if (user && user.active) {
          req.user = user;
          req.sessionToken = token;
          // Prolonge la session (expiration glissante)
          db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(Date.now() + SESSION_TTL_MS, token);
        }
      } else if (session) {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      }
    }
    next();
  });

  // Protection CSRF : toute requête de modification doit venir de l'application (en-tête personnalisé).
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('X-Requested-With') !== 'aeroclim') {
      return next(new HttpError(403, 'Requête refusée.'));
    }
    next();
  });

  const requireAuth = (req, _res, next) => (req.user ? next() : next(new HttpError(401, 'Veuillez vous connecter.')));
  const requireAdmin = (req, _res, next) =>
    req.user?.role === 'admin' ? next() : next(new HttpError(403, 'Accès réservé aux administrateurs.'));
  // Tant que le mot de passe provisoire n'a pas été changé, seules quelques routes sont accessibles.
  const requirePasswordChanged = (req, _res, next) =>
    req.user?.must_change_password ? next(new HttpError(403, 'Vous devez changer votre mot de passe provisoire.')) : next();

  // ---------- Limitation des tentatives de connexion ----------
  const attempts = new Map();
  function tooManyAttempts(key) {
    const now = Date.now();
    const entry = attempts.get(key);
    if (!entry || entry.reset < now) return false;
    return entry.count >= 8;
  }
  function recordFailure(key) {
    const now = Date.now();
    const entry = attempts.get(key);
    if (!entry || entry.reset < now) attempts.set(key, { count: 1, reset: now + 15 * 60 * 1000 });
    else entry.count++;
  }

  // ---------- Authentification ----------
  app.post('/api/login', (req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const key = `${req.ip}|${username}`;
    if (tooManyAttempts(key)) fail(429, 'Trop de tentatives. Réessayez dans 15 minutes.');
    // Connexion avec l'identifiant (prenom.nom) ou l'adresse e-mail
    let user = q.userByUsername.get(username);
    if (!user && username.includes('@')) {
      const matches = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND active = 1').all(username);
      if (matches.length === 1) user = matches[0];
    }
    if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
      recordFailure(key);
      fail(401, 'Identifiant ou mot de passe incorrect.');
    }
    attempts.delete(key);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    createSession(res, user.id);
    audit(user.id, 'login');
    res.json({ user: publicUser(user) });
  });

  // ---------- Mot de passe oublié / première connexion ----------
  function checkPasswordRules(pwd) {
    if (pwd.length < 8) fail(400, 'Le mot de passe doit contenir au moins 8 caractères.');
    if (pwd.length > 200) fail(400, 'Mot de passe trop long.');
    if (!/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) fail(400, 'Le mot de passe doit contenir au moins une lettre et un chiffre.');
  }

  const TOKEN_TTL = { reset: 60 * 60 * 1000, activate: 48 * 60 * 60 * 1000 };
  const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

  // Adresse de l'application pour les liens envoyés par e-mail.
  // Sans adresse configurée, on n'accepte l'adresse de la requête que pour un usage local (protection contre
  // la falsification de l'en-tête Host, qui permettrait de détourner les liens de réinitialisation).
  function linkBase(req) {
    const configured = (getSetting('app_url') || appUrl || '').replace(/\/+$/, '');
    if (configured) return configured;
    const host = String(req.get('host') || '');
    const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    const local =
      /^(localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(hostname) ||
      /^[a-z0-9-]+$/i.test(hostname);
    if (!local) {
      fail(503, "L'adresse de l'application n'est pas configurée : un administrateur doit la renseigner dans l'onglet Paramètres.");
    }
    return `${req.protocol}://${host}`;
  }

  function createPasswordToken(user, purpose) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM password_tokens WHERE expires_at < ? OR (user_id = ? AND purpose = ?)').run(Date.now(), user.id, purpose);
    db.prepare('INSERT INTO password_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)').run(
      hashToken(token), user.id, purpose, Date.now() + TOKEN_TTL[purpose]
    );
    return token;
  }

  async function sendPasswordLink(user, purpose, base) {
    const token = createPasswordToken(user, purpose);
    const link = `${base}/#/mot-de-passe?token=${token}`;
    const text =
      purpose === 'activate'
        ? `Bonjour ${user.first_name},\n\nVotre accès à l'application de gestion des congés AEROCLIM est prêt.\n` +
          `Pour confirmer votre adresse e-mail et créer votre mot de passe, cliquez sur ce lien (valable 48 heures) :\n\n${link}\n\n` +
          `Votre identifiant : ${user.username} (vous pourrez aussi vous connecter avec votre adresse e-mail).\n\n` +
          `Si vous n'êtes pas à l'origine de cette demande, ignorez simplement ce message.\n\nAEROCLIM – Gestion des congés`
        : `Bonjour ${user.first_name},\n\nVous avez demandé à réinitialiser votre mot de passe de l'application de gestion des congés AEROCLIM.\n` +
          `Pour choisir un nouveau mot de passe, cliquez sur ce lien (valable 1 heure) :\n\n${link}\n\n` +
          `Votre identifiant : ${user.username}\n\n` +
          `Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable.\n\nAEROCLIM – Gestion des congés`;
    const subject = purpose === 'activate' ? 'Créez votre mot de passe – AEROCLIM Congés' : 'Réinitialisation de votre mot de passe – AEROCLIM Congés';
    await mailer.send(user.email, subject, text, { throwOnError: true });
    audit(user.id, purpose === 'activate' ? 'activation_link_sent' : 'reset_link_sent');
  }

  const linkRequests = new Map();
  app.post('/api/password/request', async (req, res) => {
    const purpose = req.body?.purpose === 'activate' ? 'activate' : 'reset';
    const login = String(req.body?.login || '').trim().toLowerCase();
    if (!login) fail(400, purpose === 'activate' ? 'Indiquez votre adresse e-mail.' : 'Indiquez votre adresse e-mail ou votre identifiant.');
    if (purpose === 'activate' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login)) fail(400, 'Adresse e-mail invalide.');
    // Limite : 5 demandes par quart d'heure et par adresse IP
    const now = Date.now();
    const entry = linkRequests.get(req.ip);
    if (entry && entry.reset > now && entry.count >= 5) fail(429, 'Trop de demandes. Réessayez dans 15 minutes.');
    if (!entry || entry.reset < now) linkRequests.set(req.ip, { count: 1, reset: now + 15 * 60 * 1000 });
    else entry.count++;
    if (!mailer?.enabled) {
      fail(503, "L'envoi d'e-mails n'est pas encore configuré. Contactez Elodie Cordonnier ou Marco Morera.");
    }
    const base = linkBase(req);
    const users = login.includes('@')
      ? db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND active = 1').all(login)
      : purpose === 'reset'
        ? db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE AND active = 1 AND email IS NOT NULL').all(login)
        : [];
    for (const user of users) await sendPasswordLink(user, purpose, base);
    // Réponse identique que l'adresse existe ou non (on ne révèle pas qui a un compte)
    res.json({ ok: true });
  });

  function findValidToken(token) {
    const row = token
      ? db.prepare('SELECT * FROM password_tokens WHERE token_hash = ?').get(hashToken(String(token)))
      : null;
    if (!row || row.used_at || row.expires_at < Date.now()) return null;
    const user = q.userById.get(row.user_id);
    return user && user.active ? { row, user } : null;
  }

  app.post('/api/password/check', (req, res) => {
    const found = findValidToken(req.body?.token);
    if (!found) fail(400, 'Ce lien n\'est plus valable (déjà utilisé ou expiré). Faites une nouvelle demande.');
    res.json({ purpose: found.row.purpose, first_name: found.user.first_name, username: found.user.username });
  });

  app.post('/api/password/reset', (req, res) => {
    const found = findValidToken(req.body?.token);
    if (!found) fail(400, 'Ce lien n\'est plus valable (déjà utilisé ou expiré). Faites une nouvelle demande.');
    const password = String(req.body?.password || '');
    checkPasswordRules(password);
    const { row, user } = found;
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
      db.prepare('UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(Date.now(), user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    });
    audit(user.id, row.purpose === 'activate' ? 'account_activated' : 'password_reset_by_link');
    createSession(res, user.id);
    res.json({ user: publicUser(q.userById.get(user.id)) });
  });

  app.post('/api/logout', (req, res) => {
    if (req.sessionToken) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/me', requireAuth, (req, res) => {
    const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0').get(req.user.id).n;
    const pendingToReview =
      req.user.role === 'admin'
        ? db.prepare("SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'pending' AND user_id != ?").get(req.user.id).n
        : 0;
    res.json({
      user: publicUser(req.user),
      balances: bal.computeBalances(db, req.user),
      unread,
      pendingToReview,
      mailEnabled: Boolean(mailer?.enabled),
      today: cal.todayStr(),
    });
  });

  app.post('/api/me/password', requireAuth, (req, res) => {
    const current = String(req.body?.current || '');
    const next = String(req.body?.password || '');
    if (!bcrypt.compareSync(current, req.user.password_hash)) fail(400, 'Le mot de passe actuel est incorrect.');
    checkPasswordRules(next);
    if (next === current) fail(400, "Le nouveau mot de passe doit être différent de l'ancien.");
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(bcrypt.hashSync(next, 10), req.user.id);
    // Déconnecte les autres sessions
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, req.sessionToken);
    audit(req.user.id, 'password_changed');
    res.json({ ok: true });
  });

  app.patch('/api/me', requireAuth, requirePasswordChanged, (req, res) => {
    const email = String(req.body?.email ?? '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Adresse e-mail invalide.');
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email || null, req.user.id);
    res.json({ user: publicUser(q.userById.get(req.user.id)) });
  });

  app.get('/api/validators', requireAuth, (req, res) => {
    const list = validatorsFor(req.user);
    res.json({
      validators: list.map((a) => ({ id: a.id, name: fullName(a) })),
      defaultPrimary: list[0]?.id || null,
      defaultBackup: list[1]?.id || null,
    });
  });

  // ---------- Référentiels ----------
  app.get('/api/leave-types', requireAuth, (_req, res) => res.json(bal.LEAVE_TYPES));

  app.get('/api/holidays', requireAuth, (req, res) => {
    const year = Number(req.query.year) || Number(cal.todayStr().slice(0, 4));
    const list = cal.frenchHolidays(year);
    res.json(Object.entries(list).map(([date, label]) => ({ date, label })).sort((a, b) => a.date.localeCompare(b.date)));
  });

  // ---------- Demandes de congés ----------
  function validateRequestInput(body) {
    const type = String(body?.type || '');
    const start_date = String(body?.start_date || '');
    const end_date = String(body?.end_date || start_date);
    const start_period = body?.start_period === 'pm' ? 'pm' : 'full';
    const end_period = body?.end_period === 'am' ? 'am' : 'full';
    const comment = String(body?.comment || '').trim().slice(0, 500);
    if (!bal.LEAVE_TYPE_MAP[type]) fail(400, "Type d'absence invalide.");
    if (!cal.parseDate(start_date) || !cal.parseDate(end_date)) fail(400, 'Dates invalides.');
    if (end_date < start_date) fail(400, 'La date de fin doit être postérieure à la date de début.');
    const spanDays = (cal.parseDate(end_date) - cal.parseDate(start_date)) / 86400000;
    if (spanDays > 366) fail(400, 'Une demande ne peut pas dépasser un an.');
    const days = cal.countWorkingDays(start_date, end_date, start_period, end_period);
    if (days <= 0) fail(400, 'La période sélectionnée ne contient aucun jour ouvré.');
    return { type, start_date, end_date, start_period, end_period, comment, days };
  }

  function findOverlap(userId, input, excludeId = 0) {
    return db
      .prepare(
        `SELECT * FROM leave_requests WHERE user_id = ? AND id != ? AND status IN ('pending', 'approved')
         AND start_date <= ? AND end_date >= ?`
      )
      .all(userId, excludeId, input.end_date, input.start_date)
      .find((r) => {
        // Comparaison par demi-journées (matin / après-midi)
        const a = halfDayRange(r);
        const b = halfDayRange(input);
        return a[0] <= b[1] && b[0] <= a[1];
      });
  }

  function halfDayRange(r) {
    const s = (cal.parseDate(r.start_date).getTime() / 86400000) * 2 + (r.start_period === 'pm' ? 1 : 0);
    const e = (cal.parseDate(r.end_date).getTime() / 86400000) * 2 + (r.end_period === 'am' ? 0 : 1);
    return [s, e];
  }

  function buildWarnings(user, input, excludePending = 0) {
    const warnings = [];
    const available = bal.availableForRequest(db, user, input.type, input.start_date);
    if (available) {
      const avail = available.available + excludePending;
      if (input.days > avail) {
        warnings.push(`Solde insuffisant : ${avail} jour(s) disponible(s) (${available.label}) pour ${input.days} jour(s) demandé(s).`);
      }
    }
    if (input.start_date < cal.todayStr() && input.type !== 'maladie') warnings.push('La demande porte sur des dates passées.');
    return { warnings, available };
  }

  app.post('/api/requests/preview', requireAuth, requirePasswordChanged, (req, res) => {
    const targetUser = req.user.role === 'admin' && req.body?.user_id ? q.userById.get(Number(req.body.user_id)) : req.user;
    if (!targetUser) fail(404, 'Salarié introuvable.');
    const input = validateRequestInput(req.body);
    const { warnings, available } = buildWarnings(targetUser, input);
    const overlap = findOverlap(targetUser.id, input);
    if (overlap) warnings.unshift(`Chevauche une demande existante : ${describeRequest(overlap)}.`);
    res.json({ days: input.days, warnings, available, blocking: Boolean(overlap) });
  });

  app.get('/api/requests/mine', requireAuth, (req, res) => {
    const rows = db
      .prepare(
        `SELECT r.*, d.first_name AS decided_by_first, d.last_name AS decided_by_last,
                v.first_name || ' ' || v.last_name AS validator_name, b.first_name || ' ' || b.last_name AS backup_validator_name
         FROM leave_requests r LEFT JOIN users d ON d.id = r.decided_by
         LEFT JOIN users v ON v.id = r.validator_id LEFT JOIN users b ON b.id = r.backup_validator_id
         WHERE r.user_id = ? ORDER BY r.start_date DESC, r.id DESC`
      )
      .all(req.user.id);
    res.json(rows);
  });

  app.post('/api/requests', requireAuth, requirePasswordChanged, (req, res) => {
    const input = validateRequestInput(req.body);
    const overlap = findOverlap(req.user.id, input);
    if (overlap) fail(409, `Cette période chevauche une demande existante : ${describeRequest(overlap)}.`);
    const { primary, backup } = resolveValidators(req.user, req.body);
    const { warnings } = buildWarnings(req.user, input);
    const info = db
      .prepare(
        `INSERT INTO leave_requests (user_id, type, start_date, start_period, end_date, end_period, days, comment,
                                     validator_id, backup_validator_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(req.user.id, input.type, input.start_date, input.start_period, input.end_date, input.end_period, input.days,
        input.comment || null, primary.id, backup?.id || null);
    const created = q.requestById.get(info.lastInsertRowid);
    audit(req.user.id, 'request_created', { id: created.id, validator_id: primary.id, backup_validator_id: backup?.id || null });
    const name = fullName(req.user);
    const what = describeRequest(created);
    const note = created.comment ? ` Commentaire : « ${created.comment} »` : '';
    notify(
      primary,
      `Nouvelle demande de ${name} à valider en priorité : ${what}.${backup ? ` (Second valideur : ${fullName(backup)}.)` : ''}${note}`,
      '#/admin/demandes',
      `[À valider] Demande de congés de ${name}`
    );
    if (backup) {
      notify(
        backup,
        `Nouvelle demande de ${name} (vous êtes second valideur, ${fullName(primary)} en priorité) : ${what}.${note}`,
        '#/admin/demandes',
        `[Second valideur] Demande de congés de ${name}`
      );
    }
    notify(
      req.user,
      `Votre demande a bien été envoyée : ${what}. Valideur prioritaire : ${fullName(primary)}${backup ? `, second valideur : ${fullName(backup)}` : ''}.`,
      '#/mes-demandes',
      'Votre demande de congés a bien été envoyée'
    );
    res.status(201).json({ request: created, warnings });
  });

  app.post('/api/requests/:id/cancel', requireAuth, requirePasswordChanged, (req, res) => {
    const r = q.requestById.get(Number(req.params.id));
    if (!r || r.user_id !== req.user.id) fail(404, 'Demande introuvable.');
    if (!['pending', 'approved'].includes(r.status)) fail(400, 'Cette demande ne peut plus être annulée.');
    if (r.status === 'approved' && r.start_date <= cal.todayStr()) {
      fail(400, "Une absence déjà commencée ne peut pas être annulée. Contactez un administrateur.");
    }
    db.prepare("UPDATE leave_requests SET status = 'cancelled' WHERE id = ?").run(r.id);
    audit(req.user.id, 'request_cancelled', { id: r.id });
    const name = fullName(req.user);
    for (const v of requestValidators(r)) {
      notify(v, `${name} a annulé sa demande : ${describeRequest(r)}.`, '#/admin/demandes', `Annulation de congés – ${name}`);
    }
    notify(req.user, `Vous avez annulé votre demande : ${describeRequest(r)}.`, '#/mes-demandes', 'Annulation de votre demande de congés');
    res.json({ ok: true });
  });

  // ---------- Planning partagé ----------
  app.get('/api/calendar', requireAuth, requirePasswordChanged, (req, res) => {
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    if (!cal.parseDate(from) || !cal.parseDate(to) || to < from) fail(400, 'Période invalide.');
    const isAdmin = req.user.role === 'admin';
    const rows = db
      .prepare(
        `SELECT r.id, r.user_id, r.type, r.start_date, r.start_period, r.end_date, r.end_period, r.days, r.status,
                u.first_name, u.last_name
         FROM leave_requests r JOIN users u ON u.id = r.user_id
         WHERE u.active = 1 AND r.start_date <= ? AND r.end_date >= ?
           AND (r.status = 'approved' OR (r.status = 'pending' AND (? = 1 OR r.user_id = ?)))
         ORDER BY u.last_name, u.first_name, r.start_date`
      )
      .all(to, from, isAdmin ? 1 : 0, req.user.id);
    // Les salariés ne voient pas le motif des absences des collègues.
    const events = rows.map((r) => (isAdmin || r.user_id === req.user.id ? r : { ...r, type: 'absence' }));
    const users = db
      .prepare('SELECT id, first_name, last_name FROM users WHERE active = 1 ORDER BY last_name, first_name')
      .all();
    const holidays = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      for (const [date, label] of Object.entries(cal.frenchHolidays(y))) {
        if (date >= from && date <= to) holidays.push({ date, label });
      }
    }
    res.json({ events, users, holidays });
  });

  // ---------- Notifications ----------
  app.get('/api/notifications', requireAuth, (req, res) => {
    res.json(db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(req.user.id));
  });
  app.post('/api/notifications/read-all', requireAuth, (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
    res.json({ ok: true });
  });

  // =================== ADMINISTRATION ===================
  const admin = express.Router();
  admin.use(requireAuth, requirePasswordChanged, requireAdmin);

  admin.get('/requests', (req, res) => {
    const where = [];
    const params = [];
    if (req.query.status) {
      where.push('r.status = ?');
      params.push(String(req.query.status));
    }
    if (req.query.user_id) {
      where.push('r.user_id = ?');
      params.push(Number(req.query.user_id));
    }
    if (req.query.year) {
      where.push("strftime('%Y', r.start_date) = ?");
      params.push(String(req.query.year));
    }
    const rows = db
      .prepare(
        `SELECT r.*, u.first_name, u.last_name, u.username,
                d.first_name AS decided_by_first, d.last_name AS decided_by_last,
                v.first_name || ' ' || v.last_name AS validator_name, b.first_name || ' ' || b.last_name AS backup_validator_name
         FROM leave_requests r JOIN users u ON u.id = r.user_id LEFT JOIN users d ON d.id = r.decided_by
         LEFT JOIN users v ON v.id = r.validator_id LEFT JOIN users b ON b.id = r.backup_validator_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,
                  CASE WHEN r.status = 'pending' AND r.validator_id = ? THEN 0
                       WHEN r.status = 'pending' AND r.backup_validator_id = ? THEN 1 ELSE 2 END,
                  r.start_date DESC, r.id DESC
         LIMIT 1000`
      )
      .all(...params, req.user.id, req.user.id);
    // Pour les demandes en attente : solde disponible et collègues absents sur la même période
    const enriched = rows.map((r) => {
      if (r.status !== 'pending') return r;
      const user = q.userById.get(r.user_id);
      const { warnings } = buildWarnings(user, r, r.days);
      const others = db
        .prepare(
          `SELECT u.first_name, u.last_name FROM leave_requests l JOIN users u ON u.id = l.user_id
           WHERE l.status = 'approved' AND l.user_id != ? AND l.start_date <= ? AND l.end_date >= ?
           GROUP BY l.user_id`
        )
        .all(r.user_id, r.end_date, r.start_date)
        .map((o) => `${o.first_name} ${o.last_name}`);
      return { ...r, warnings, others_absent: others };
    });
    res.json(enriched);
  });

  admin.post('/requests/:id/decide', (req, res) => {
    const r = q.requestById.get(Number(req.params.id));
    if (!r) fail(404, 'Demande introuvable.');
    const decision = req.body?.decision;
    const comment = String(req.body?.comment || '').trim().slice(0, 500);
    if (!['approved', 'refused', 'cancelled'].includes(decision)) fail(400, 'Décision invalide.');
    if (r.user_id === req.user.id) fail(403, 'Vous ne pouvez pas traiter votre propre demande : elle doit être validée par un autre administrateur.');
    if (decision === 'cancelled') {
      if (r.status !== 'approved') fail(400, 'Seule une absence acceptée peut être annulée.');
    } else if (r.status !== 'pending') {
      fail(400, 'Cette demande a déjà été traitée.');
    }
    if (decision === 'refused' && !comment) fail(400, 'Merci de préciser le motif du refus.');
    db.prepare(
      "UPDATE leave_requests SET status = ?, admin_comment = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?"
    ).run(decision, comment || null, req.user.id, r.id);
    audit(req.user.id, `request_${decision}`, { id: r.id });
    const employee = q.userById.get(r.user_id);
    const label = STATUS_LABELS[decision];
    notify(
      employee,
      `Votre demande (${describeRequest(r)}) a été ${label} par ${req.user.first_name} ${req.user.last_name}.${comment ? ` Commentaire : ${comment}` : ''}`,
      '#/mes-demandes',
      `Votre demande de congés a été ${label}`
    );
    // Prévient l'autre valideur que la demande est traitée
    for (const v of requestValidators(r)) {
      if (v.id === req.user.id) continue;
      notify(
        v,
        `La demande de ${fullName(employee)} (${describeRequest(r)}) a été ${label} par ${fullName(req.user)}.${comment ? ` Commentaire : ${comment}` : ''}`,
        '#/admin/demandes',
        `Demande de ${fullName(employee)} ${label}`
      );
    }
    res.json({ request: q.requestById.get(r.id) });
  });

  // Saisie directe d'une absence par un administrateur (ex. arrêt maladie) : acceptée d'office.
  admin.post('/requests', (req, res) => {
    const employee = q.userById.get(Number(req.body?.user_id));
    if (!employee) fail(404, 'Salarié introuvable.');
    const input = validateRequestInput(req.body);
    const overlap = findOverlap(employee.id, input);
    if (overlap) fail(409, `Cette période chevauche une demande existante : ${describeRequest(overlap)}.`);
    const info = db
      .prepare(
        `INSERT INTO leave_requests (user_id, type, start_date, start_period, end_date, end_period, days, comment,
                                     status, decided_by, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, datetime('now'))`
      )
      .run(employee.id, input.type, input.start_date, input.start_period, input.end_date, input.end_period, input.days, input.comment || null, req.user.id);
    const created = q.requestById.get(info.lastInsertRowid);
    audit(req.user.id, 'request_created_by_admin', { id: created.id, user_id: employee.id });
    notify(employee, `Une absence a été enregistrée pour vous : ${describeRequest(created)}.`, '#/mes-demandes', 'Absence enregistrée');
    res.status(201).json({ request: created });
  });

  // ---------- Paramètres généraux ----------
  function generalSettings() {
    const admins = q.admins.all().sort((a, b) => a.last_name.localeCompare(b.last_name));
    const ordered = validatorsFor({ id: 0 });
    return {
      admins: admins.map((a) => ({ id: a.id, name: fullName(a), email: a.email })),
      defaultValidator: ordered[0]?.id || null,
      defaultBackup: ordered[1]?.id || null,
      appUrl: getSetting('app_url') || appUrl || '',
    };
  }

  admin.get('/settings', (_req, res) => res.json(generalSettings()));

  admin.put('/settings', (req, res) => {
    const admins = q.admins.all();
    const isAdmin = (id) => admins.some((a) => a.id === Number(id));
    const primary = req.body?.defaultValidator ? Number(req.body.defaultValidator) : null;
    const backup = req.body?.defaultBackup ? Number(req.body.defaultBackup) : null;
    if (primary && !isAdmin(primary)) fail(400, 'Le valideur prioritaire doit être un administrateur actif.');
    if (backup && !isAdmin(backup)) fail(400, 'Le second valideur doit être un administrateur actif.');
    if (primary && backup && primary === backup) fail(400, 'Choisissez deux valideurs différents.');
    let url = String(req.body?.appUrl || '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\/[^\s/]+/.test(url)) fail(400, "Adresse de l'application invalide (ex. https://conges.aeroclim.fr).");
    setSetting('default_validator_id', primary || '');
    setSetting('default_backup_validator_id', backup || '');
    setSetting('app_url', url);
    audit(req.user.id, 'settings_updated', { primary, backup, url });
    res.json(generalSettings());
  });

  // ---------- Paramètres d'envoi des e-mails ----------
  admin.get('/mail-settings', (_req, res) => {
    res.json({ enabled: Boolean(mailer?.enabled), source: mailer?.source || null, settings: mailer?.publicSettings?.() || null });
  });

  admin.put('/mail-settings', (req, res) => {
    if (!mailer?.saveSettings) fail(500, 'Configuration indisponible.');
    let host = String(req.body?.host || '').trim();
    let port = Number(req.body?.port);
    let secure = Boolean(req.body?.secure);
    const user = String(req.body?.user || '').trim();
    let password = String(req.body?.password || '');
    // Une adresse Gmail ne peut envoyer que par le serveur de Gmail : on corrige automatiquement
    if (/@(gmail|googlemail)\.com$/i.test(user) && !/(^|\.)gmail\.com$/i.test(host)) {
      host = 'smtp.gmail.com';
      port = 465;
      secure = true;
    }
    // Les mots de passe d'application Gmail s'affichent avec des espaces (« abcd efgh ijkl mnop ») : on les retire
    if (/(^|\.)gmail\.com$|googlemail\.com$/i.test(host)) password = password.replace(/\s+/g, '');
    const from = String(req.body?.from || '').trim();
    if (!/^[a-z0-9.-]+$/i.test(host)) fail(400, 'Serveur SMTP invalide (ex. ssl0.ovh.net).');
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(400, 'Port invalide (465 ou 587 en général).');
    if (user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user) && !/^[\w.-]+$/.test(user)) fail(400, 'Identifiant de la boîte invalide.');
    mailer.saveSettings({ host, port, secure, user, ...(password ? { password } : {}), from });
    audit(req.user.id, 'mail_settings_updated', { host, port, user });
    res.json({ enabled: mailer.enabled, source: mailer.source, settings: mailer.publicSettings() });
  });

  admin.delete('/mail-settings', (req, res) => {
    mailer?.clearSettings?.();
    audit(req.user.id, 'mail_settings_cleared');
    res.json({ enabled: Boolean(mailer?.enabled), source: mailer?.source || null, settings: mailer?.publicSettings?.() || null });
  });

  // Envoi d'un e-mail de test (à l'adresse indiquée, ou à celle de l'administrateur connecté)
  admin.post('/test-email', async (req, res) => {
    const to = String(req.body?.to || req.user.email || '').trim();
    if (!to) fail(400, "Indiquez une adresse de destination pour le test, ou renseignez votre adresse dans « Mon profil ».");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) fail(400, 'Adresse de destination invalide.');
    if (!mailer?.enabled) fail(400, "L'envoi d'e-mails n'est pas encore configuré : remplissez les paramètres ci-dessus et enregistrez.");
    if (mailer.verify) await mailer.verify();
    await mailer.send(
      to,
      'Test – AEROCLIM Congés',
      `Bonjour,\n\nCet e-mail confirme que l'envoi des notifications de l'application de gestion des congés AEROCLIM fonctionne.\n\nAEROCLIM – Gestion des congés`,
      { throwOnError: true }
    );
    audit(req.user.id, 'mail_test_sent', { to });
    res.json({ ok: true, to });
  });

  // ---------- Invitations (lien de première connexion par e-mail) ----------
  admin.post('/users/:id/invite', async (req, res) => {
    const user = q.userById.get(Number(req.params.id));
    if (!user || !user.active) fail(404, 'Salarié introuvable ou désactivé.');
    if (!user.email) fail(400, "Ce salarié n'a pas d'adresse e-mail : saisissez-la d'abord.");
    if (!mailer?.enabled) fail(400, "L'envoi d'e-mails n'est pas configuré (onglet Paramètres).");
    await sendPasswordLink(user, 'activate', linkBase(req));
    res.json({ ok: true, to: user.email });
  });

  admin.post('/invite-all', async (req, res) => {
    if (!mailer?.enabled) fail(400, "L'envoi d'e-mails n'est pas configuré (onglet Paramètres).");
    const base = linkBase(req);
    const users = db
      .prepare("SELECT * FROM users WHERE active = 1 AND must_change_password = 1 AND email IS NOT NULL AND email != ''")
      .all();
    const sent = [];
    const failed = [];
    for (const u of users) {
      try {
        await sendPasswordLink(u, 'activate', base);
        sent.push(`${u.first_name} ${u.last_name}`);
      } catch (err) {
        failed.push(`${u.first_name} ${u.last_name} (${err.message})`);
      }
    }
    audit(req.user.id, 'invite_all', { sent: sent.length, failed: failed.length });
    res.json({ sent, failed });
  });

  // ---------- Salariés ----------
  function readUserInput(body, existing) {
    const first_name = titleCase(String(body?.first_name ?? existing?.first_name ?? '').trim());
    const last_name = String(body?.last_name ?? existing?.last_name ?? '').trim().toUpperCase();
    if (!first_name || !last_name) fail(400, 'Le nom et le prénom sont obligatoires.');
    const email = String(body?.email ?? existing?.email ?? '').trim() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Adresse e-mail invalide.');
    const role = (body?.role ?? existing?.role) === 'admin' ? 'admin' : 'employee';
    const hire_date = String(body?.hire_date ?? existing?.hire_date ?? '').trim() || null;
    if (hire_date && !cal.parseDate(hire_date)) fail(400, "Date d'entrée invalide.");
    const cp = Number(body?.cp_days_per_year ?? existing?.cp_days_per_year ?? 25);
    const rtt = Number(body?.rtt_days_per_year ?? existing?.rtt_days_per_year ?? 0);
    if (!Number.isFinite(cp) || cp < 0 || cp > 60) fail(400, 'Nombre de jours de CP invalide.');
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 60) fail(400, 'Nombre de jours de RTT invalide.');
    const active = body?.active === undefined ? (existing ? existing.active : 1) : body.active ? 1 : 0;
    return { first_name, last_name, email, role, hire_date, cp_days_per_year: cp, rtt_days_per_year: rtt, active };
  }

  admin.get('/users', (_req, res) => {
    const users = db.prepare('SELECT * FROM users ORDER BY active DESC, last_name, first_name').all();
    res.json(users.map((u) => ({ ...publicUser(u), balances: bal.computeBalances(db, u) })));
  });

  admin.post('/users', (req, res) => {
    const data = readUserInput(req.body);
    let username = String(req.body?.username || '').trim().toLowerCase() || makeUsername(data.first_name, data.last_name);
    if (!/^[a-z0-9.-]{3,60}$/.test(username)) fail(400, 'Identifiant invalide (lettres minuscules, chiffres, points et tirets).');
    if (q.userByUsername.get(username)) fail(409, `L'identifiant « ${username} » existe déjà.`);
    const password = generatePassword();
    const info = db
      .prepare(
        `INSERT INTO users (username, first_name, last_name, email, role, password_hash, must_change_password, active,
                            hire_date, cp_days_per_year, rtt_days_per_year)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
      )
      .run(username, data.first_name, data.last_name, data.email, data.role, bcrypt.hashSync(password, 10), data.active, data.hire_date, data.cp_days_per_year, data.rtt_days_per_year);
    audit(req.user.id, 'user_created', { id: Number(info.lastInsertRowid), username });
    res.status(201).json({ user: publicUser(q.userById.get(info.lastInsertRowid)), temporaryPassword: password });
  });

  admin.put('/users/:id', (req, res) => {
    const existing = q.userById.get(Number(req.params.id));
    if (!existing) fail(404, 'Salarié introuvable.');
    const data = readUserInput(req.body, existing);
    if (existing.id === req.user.id && (data.role !== 'admin' || !data.active)) {
      fail(400, 'Vous ne pouvez pas retirer vos propres droits administrateur ni désactiver votre compte.');
    }
    db.prepare(
      `UPDATE users SET first_name = ?, last_name = ?, email = ?, role = ?, hire_date = ?, cp_days_per_year = ?,
                        rtt_days_per_year = ?, active = ? WHERE id = ?`
    ).run(data.first_name, data.last_name, data.email, data.role, data.hire_date, data.cp_days_per_year, data.rtt_days_per_year, data.active, existing.id);
    if (!data.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    audit(req.user.id, 'user_updated', { id: existing.id });
    res.json({ user: publicUser(q.userById.get(existing.id)) });
  });

  admin.post('/users/:id/reset-password', (req, res) => {
    const user = q.userById.get(Number(req.params.id));
    if (!user) fail(404, 'Salarié introuvable.');
    const password = generatePassword();
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    });
    audit(req.user.id, 'password_reset', { id: user.id });
    res.json({ temporaryPassword: password, username: user.username });
  });

  // ---------- Ajustements de soldes ----------
  admin.get('/users/:id/adjustments', (req, res) => {
    const rows = db
      .prepare(
        `SELECT a.*, u.first_name AS by_first, u.last_name AS by_last FROM balance_adjustments a
         LEFT JOIN users u ON u.id = a.created_by WHERE a.user_id = ? ORDER BY a.id DESC`
      )
      .all(Number(req.params.id));
    res.json(rows);
  });

  admin.post('/users/:id/adjustments', (req, res) => {
    const user = q.userById.get(Number(req.params.id));
    if (!user) fail(404, 'Salarié introuvable.');
    const counter = req.body?.counter === 'rtt' ? 'rtt' : 'cp';
    const days = Number(req.body?.days);
    const period = Number(req.body?.period);
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 100) fail(400, 'Nombre de jours invalide.');
    if (Math.round(days * 2) !== days * 2) fail(400, 'Le nombre de jours doit être un multiple de 0,5.');
    if (!Number.isInteger(period) || period < 2000 || period > 2100) fail(400, 'Période invalide.');
    if (!reason) fail(400, 'Merci de préciser le motif de la correction.');
    db.prepare('INSERT INTO balance_adjustments (user_id, counter, period, days, reason, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(
      user.id, counter, period, days, reason, req.user.id
    );
    audit(req.user.id, 'balance_adjusted', { user_id: user.id, counter, period, days });
    res.status(201).json({ balances: bal.computeBalances(db, user) });
  });

  admin.delete('/adjustments/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM balance_adjustments WHERE id = ?').get(Number(req.params.id));
    if (!row) fail(404, 'Correction introuvable.');
    db.prepare('DELETE FROM balance_adjustments WHERE id = ?').run(row.id);
    audit(req.user.id, 'balance_adjustment_deleted', row);
    res.json({ ok: true });
  });

  // ---------- Export CSV ----------
  admin.get('/export.csv', (req, res) => {
    const year = Number(req.query.year) || Number(cal.todayStr().slice(0, 4));
    const rows = db
      .prepare(
        `SELECT r.*, u.last_name, u.first_name FROM leave_requests r JOIN users u ON u.id = r.user_id
         WHERE r.start_date <= ? AND r.end_date >= ? ORDER BY u.last_name, u.first_name, r.start_date`
      )
      .all(`${year}-12-31`, `${year}-01-01`);
    const esc = (v) => {
      const s = String(v ?? '');
      // Neutralise les formules (injection CSV) et échappe les guillemets
      const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
      return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = [['Nom', 'Prénom', 'Type', 'Début', 'Fin', 'Jours ouvrés', 'Statut', 'Commentaire salarié', 'Commentaire admin', 'Demandé le'].join(';')];
    for (const r of rows) {
      lines.push(
        [
          r.last_name,
          r.first_name,
          bal.LEAVE_TYPE_MAP[r.type]?.label || r.type,
          frDate(r.start_date) + (r.start_period === 'pm' ? ' après-midi' : ''),
          frDate(r.end_date) + (r.end_period === 'am' ? ' matin' : ''),
          String(r.days).replace('.', ','),
          STATUS_LABELS[r.status],
          r.comment,
          r.admin_comment,
          r.created_at,
        ]
          .map(esc)
          .join(';')
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="conges-aeroclim-${year}.csv"`);
    res.send('﻿' + lines.join('\r\n') + '\r\n');
  });

  // ---------- Saisie mensuelle de paie ----------
  function payrollMonth(req) {
    const month = String(req.params.month || '');
    if (!payroll.monthBounds(month)) fail(400, 'Mois invalide.');
    return month;
  }
  function payrollStatus(month) {
    return db.prepare('SELECT status FROM payroll_months WHERE month = ?').get(month)?.status || 'draft';
  }

  admin.get('/payroll/:month', (req, res) => {
    res.json(payroll.getMonth(db, payrollMonth(req)));
  });

  admin.put('/payroll/:month', (req, res) => {
    const month = payrollMonth(req);
    if (payrollStatus(month) === 'closed') fail(409, 'Ce mois est clôturé. Rouvrez-le pour modifier la saisie.');
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : null;
    if (!entries) fail(400, 'Aucune saisie reçue.');
    transaction(db, () => payroll.saveEntries(db, month, entries, req.user.id));
    audit(req.user.id, 'payroll_saved', { month, count: entries.length });
    res.json(payroll.getMonth(db, month));
  });

  admin.post('/payroll/:month/close', (req, res) => {
    const month = payrollMonth(req);
    transaction(db, () => {
      // Enregistre les valeurs proposées pour les salariés pas encore saisis, afin de figer le mois
      const data = payroll.getMonth(db, month);
      const missing = data.rows.filter((r) => !r.saved).map((r) => ({ ...r.entry, user_id: r.user.id }));
      if (missing.length) payroll.saveEntries(db, month, missing, req.user.id);
      db.prepare(
        `INSERT INTO payroll_months (month, status, closed_by, closed_at) VALUES (?, 'closed', ?, datetime('now'))
         ON CONFLICT (month) DO UPDATE SET status = 'closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at`
      ).run(month, req.user.id);
    });
    audit(req.user.id, 'payroll_closed', { month });
    const data = payroll.getMonth(db, month);
    const name = `${req.user.first_name} ${req.user.last_name}`;
    for (const a of q.admins.all()) {
      if (a.id === req.user.id) continue;
      notify(a, `La saisie de paie de ${data.label} a été clôturée par ${name}. Le fichier Excel est prêt à être téléchargé.`, '#/admin/paie', `Saisie de paie ${data.label} clôturée`);
    }
    res.json(data);
  });

  admin.post('/payroll/:month/reopen', (req, res) => {
    const month = payrollMonth(req);
    db.prepare("UPDATE payroll_months SET status = 'draft', closed_by = NULL, closed_at = NULL WHERE month = ?").run(month);
    audit(req.user.id, 'payroll_reopened', { month });
    res.json(payroll.getMonth(db, month));
  });

  admin.get('/payroll/:month/export.xlsx', async (req, res) => {
    const month = payrollMonth(req);
    const buffer = await payroll.buildWorkbook(payroll.getMonth(db, month));
    audit(req.user.id, 'payroll_exported', { month });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="paie-aeroclim-${month}.xlsx"`);
    res.send(Buffer.from(buffer));
  });

  app.use('/api/admin', admin);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ressource introuvable.')));

  // ---------- Fichiers statiques ----------
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.get('/img/logo', (_req, res) => res.sendFile(path.join(publicDir, 'img', 'logo.png')));
  // Pas de cache pour le HTML, le JavaScript et le CSS : chaque mise à jour est visible immédiatement.
  app.use(
    express.static(publicDir, {
      index: 'index.html',
      setHeaders: (res, file) => {
        res.setHeader('Cache-Control', /\.(html|js|css)$/.test(file) ? 'no-cache' : 'public, max-age=86400');
      },
    })
  );

  // ---------- Gestion des erreurs ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Requête invalide.' });
    if (err instanceof HttpError || (err.status >= 400 && err.status < 500)) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Erreur interne du serveur.' });
  });

  return app;
}

module.exports = { createApp, describeRequest };
