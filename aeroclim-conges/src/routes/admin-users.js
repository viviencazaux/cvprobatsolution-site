'use strict';

// Administration : salariés, accès, invitations.

const express = require('express');
const cal = require('../lib/calendar');
const passwords = require('../lib/passwords');
const leaveTypes = require('../leave-types');
const { fail } = require('../lib/errors');
const { transaction } = require('../db');
const { publicUser } = require('../context');
const { makeUsername, titleCase } = require('../lib/names');
const { sendPasswordLink, linkBase, EMAIL_RE } = require('./auth');

function adminUserRoutes(ctx, sessions) {
  const { db, q, audit, fullName } = ctx;
  const router = express.Router();

  const find = (id) => q.userById.get(Number(id)) || fail(404, 'Salarié introuvable.');

  /** Champs reçus du formulaire ; ceux qui sont absents gardent leur valeur actuelle. */
  function readUser(body, existing) {
    const text = (key) => String(body?.[key] ?? existing?.[key] ?? '').trim().slice(0, 200);
    const flag = (key, fallback) => (body?.[key] === undefined ? (existing ? existing[key] : fallback) : body[key] ? 1 : 0);
    const first_name = titleCase(text('first_name'));
    const last_name = text('last_name').toUpperCase();
    if (!first_name || !last_name) fail(400, 'Le nom et le prénom sont obligatoires.');
    const email = text('email') || null;
    if (email && !EMAIL_RE.test(email)) fail(400, 'Adresse e-mail invalide.');
    const hire_date = text('hire_date') || null;
    if (hire_date && !cal.parseDate(hire_date)) fail(400, "Date d'entrée invalide.");
    const role = (body?.role ?? existing?.role) === 'admin' ? 'admin' : 'employee';
    return { first_name, last_name, email, hire_date, role, active: flag('active', 1), on_planning: flag('on_planning', 1) };
  }

  /** Une même adresse sur deux comptes fonctionne pour les notifications, mais pas pour se connecter. */
  function sharedEmailWarning(user) {
    if (!user.email) return null;
    const others = q.usersByEmail.all(user.email).filter((u) => u.id !== user.id);
    return others.length
      ? `Cette adresse est aussi celle de ${others.map(fullName).join(', ')} : ces comptes devront se connecter avec leur identifiant, pas avec l'adresse.`
      : null;
  }

  router.get('/users', (req, res) => {
    const year = Number(req.query.year) || Number(cal.todayStr().slice(0, 4));
    const users = db.prepare('SELECT * FROM users ORDER BY active DESC, last_name, first_name').all();
    res.json(users.map((u) => ({ ...publicUser(u), counters: leaveTypes.computeCounters(db, u, year) })));
  });

  router.post('/users', (req, res) => {
    const data = readUser(req.body);
    const username = String(req.body?.username || '').trim().toLowerCase() || makeUsername(data.first_name, data.last_name);
    if (!/^[a-z0-9.-]{3,60}$/.test(username)) fail(400, 'Identifiant invalide (lettres minuscules sans accent, chiffres, points et tirets).');
    if (q.userByUsername.get(username)) fail(409, `L'identifiant « ${username} » existe déjà.`);
    const password = passwords.generate();
    const info = db
      .prepare(
        `INSERT INTO users (username, first_name, last_name, email, role, password_hash, must_change_password, active, hire_date, on_planning)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(username, data.first_name, data.last_name, data.email, data.role, passwords.hashGenerated(password), data.active, data.hire_date, data.on_planning);
    const user = q.userById.get(info.lastInsertRowid);
    audit(req.user.id, 'user_created', { id: user.id, username });
    res.status(201).json({ user: publicUser(user), temporaryPassword: password, warning: sharedEmailWarning(user) });
  });

  router.put('/users/:id', (req, res) => {
    const existing = find(req.params.id);
    const data = readUser(req.body, existing);
    if (existing.id === req.user.id && (data.role !== 'admin' || !data.active)) {
      fail(400, 'Vous ne pouvez pas retirer vos propres droits administrateur ni désactiver votre compte.');
    }
    db.prepare('UPDATE users SET first_name = ?, last_name = ?, email = ?, role = ?, hire_date = ?, active = ?, on_planning = ? WHERE id = ?').run(
      data.first_name, data.last_name, data.email, data.role, data.hire_date, data.active, data.on_planning, existing.id
    );
    if (!data.active) sessions.closeAll(existing.id);
    const user = q.userById.get(existing.id);
    audit(req.user.id, 'user_updated', { id: existing.id });
    res.json({ user: publicUser(user), warning: data.email !== existing.email ? sharedEmailWarning(user) : null });
  });

  // Mot de passe provisoire à donner de vive voix (salarié sans e-mail)
  router.post('/users/:id/reset-password', (req, res) => {
    const user = find(req.params.id);
    const password = passwords.generate();
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(passwords.hashGenerated(password), user.id);
      if (user.id !== req.user.id) sessions.closeAll(user.id);
    });
    audit(req.user.id, 'password_reset', { id: user.id });
    res.json({ temporaryPassword: password, username: user.username });
  });

  // ---------- Invitations (lien de première connexion par e-mail) ----------
  const requireMail = () => ctx.mailer?.enabled || fail(400, "L'envoi d'e-mails n'est pas encore configuré (onglet Paramètres).");

  router.post('/users/:id/invite', (req, res) => {
    const user = find(req.params.id);
    if (!user.active) fail(400, 'Ce compte est désactivé.');
    if (!user.email) fail(400, "Ce salarié n'a pas d'adresse e-mail : saisissez-la d'abord.");
    requireMail();
    sendPasswordLink(ctx, user, 'activate', linkBase(ctx, req));
    res.json({ ok: true, to: user.email });
  });

  router.post('/invite-all', (req, res) => {
    requireMail();
    const base = linkBase(ctx, req);
    const users = db.prepare("SELECT * FROM users WHERE active = 1 AND must_change_password = 1 AND email IS NOT NULL AND email != '' ORDER BY last_name").all();
    for (const u of users) sendPasswordLink(ctx, u, 'activate', base);
    audit(req.user.id, 'invite_all', { count: users.length });
    res.json({ queued: users.map(fullName) });
  });

  return router;
}

module.exports = { adminUserRoutes };
