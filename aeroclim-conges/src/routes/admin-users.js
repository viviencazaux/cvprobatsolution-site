'use strict';

// Administration : salariés, accès, invitations.

const express = require('express');
const cal = require('../lib/calendar');
const passwords = require('../lib/passwords');
const leaveTypes = require('../leave-types');
const { fail } = require('../lib/errors');
const { isEmail, readText } = require('../lib/text');
const { transaction } = require('../db');
const { publicUser } = require('../context');
const { makeUsername, titleCase, teamName } = require('../lib/names');
const { sendPasswordLink, linkBase } = require('./auth');
const { reassignPending } = require('./requests');

function adminUserRoutes(ctx, sessions) {
  const { db, q, audit, notify, revokeLinks, fullName } = ctx;
  const router = express.Router();

  const find = (id) => q.userById.get(Number(id)) || fail(404, 'Salarié introuvable.');

  /** Champs reçus du formulaire ; ceux qui sont absents gardent leur valeur actuelle. */
  function readUser(body, existing) {
    const text = (key) => readText(body?.[key] ?? existing?.[key], 201);
    const flag = (key, fallback) => (body?.[key] === undefined ? (existing ? existing[key] : fallback) : body[key] ? 1 : 0);
    const date = (key, label) => {
      const value = text(key) || null;
      if (value && !cal.parseDate(value)) fail(400, `${label} invalide.`);
      return value;
    };
    const first_name = titleCase(text('first_name'));
    const last_name = text('last_name').toUpperCase();
    if (!first_name || !last_name) fail(400, 'Le nom et le prénom sont obligatoires.');
    const email = text('email') || null;
    if (email && !isEmail(email)) fail(400, 'Adresse e-mail invalide.');
    const hire_date = date('hire_date', "Date d'entrée");
    const role = (body?.role ?? existing?.role) === 'admin' ? 'admin' : 'employee';
    const team = teamName(text('team')).slice(0, 40);
    return { first_name, last_name, email, hire_date, role, team, on_planning: flag('on_planning', 1), ...readPresence(flag('active', 1), date('departure_date', 'Date de sortie'), existing, hire_date) };
  }

  /**
   * Compte actif et date de sortie vont ensemble : un compte désactivé reçoit la date du jour, une date passée désactive le compte.
   * La personne reste dans la saisie de paie jusqu'au mois de sa sortie.
   */
  function readPresence(active, departure, existing, hireDate) {
    const today = cal.todayStr();
    const comesBack = existing && !existing.active && active && departure === existing.departure_date;
    if (comesBack && departure && departure < today) return { active: 1, departure_date: null };
    if (departure && hireDate && departure < hireDate) fail(400, "La date de sortie est avant la date d'entrée.");
    if (departure && departure < today) return { active: 0, departure_date: departure };
    if (existing?.active && !active && !departure) return { active: 0, departure_date: today };
    return { active, departure_date: departure };
  }

  /** Une même adresse sur deux comptes fonctionne pour les notifications, mais pas pour se connecter. */
  function sharedEmailWarning(user) {
    if (!user.email) return null;
    const others = q.usersByEmail.all(user.email).filter((u) => u.id !== user.id);
    return others.length
      ? `Cette adresse est aussi celle de ${others.map(fullName).join(', ')} : ces comptes devront se connecter avec leur identifiant, pas avec l'adresse.`
      : null;
  }

  /** Un nouvel administrateur voit tout : les autres administrateurs en sont prévenus. */
  function announceNewAdmin(user, by) {
    for (const a of q.admins.all()) {
      if (a.id === by.id || a.id === user.id) continue;
      notify(a, {
        message: `${fullName(by)} a donné les droits d'administrateur à ${fullName(user)}.`,
        link: '#/admin/salaries',
        subject: `Nouvel administrateur : ${fullName(user)}`,
        mail: {
          title: 'Un nouvel administrateur',
          paragraphs: [`${fullName(by)} a donné les droits d'administrateur à ${fullName(user)} : cette personne a accès aux demandes de congés, aux comptes, à la paie et aux paramètres.`],
          buttonLabel: 'Voir les salariés',
        },
      });
    }
  }

  router.get('/users', (req, res) => {
    const year = Number(req.query.year) || Number(cal.todayStr().slice(0, 4));
    const users = db.prepare('SELECT * FROM users ORDER BY active DESC, last_name, first_name').all();
    res.json(users.map((u) => ({ ...publicUser(u), counters: leaveTypes.computeCounters(db, u, year) })));
  });

  router.post('/users', async (req, res) => {
    const data = readUser(req.body);
    const username = readText(req.body?.username, 61).toLowerCase() || makeUsername(data.first_name, data.last_name);
    if (!/^[a-z0-9.-]{3,60}$/.test(username)) fail(400, 'Identifiant invalide (lettres minuscules sans accent, chiffres, points et tirets).');
    const password = passwords.generate();
    const hash = await passwords.hash(password);
    if (q.userByUsername.get(username)) fail(409, `L'identifiant « ${username} » existe déjà.`);
    const info = db
      .prepare(
        `INSERT INTO users (username, first_name, last_name, email, role, password_hash, must_change_password, active, hire_date, departure_date, on_planning, team)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
      )
      .run(username, data.first_name, data.last_name, data.email, data.role, hash, data.active, data.hire_date, data.departure_date, data.on_planning, data.team);
    const user = q.userById.get(info.lastInsertRowid);
    audit(req.user.id, 'user_created', { id: user.id, username });
    if (user.role === 'admin') announceNewAdmin(user, req.user);
    res.status(201).json({ user: publicUser(user), temporaryPassword: password, warning: sharedEmailWarning(user) });
  });

  router.put('/users/:id', (req, res) => {
    const existing = find(req.params.id);
    const data = readUser(req.body, existing);
    if (existing.id === req.user.id && (data.role !== 'admin' || !data.active)) {
      fail(400, 'Vous ne pouvez pas retirer vos propres droits administrateur ni désactiver votre compte.');
    }
    const newEmail = data.email !== existing.email;
    transaction(db, () => {
      db.prepare('UPDATE users SET first_name = ?, last_name = ?, email = ?, role = ?, hire_date = ?, departure_date = ?, active = ?, on_planning = ?, team = ? WHERE id = ?').run(
        data.first_name, data.last_name, data.email, data.role, data.hire_date, data.departure_date, data.active, data.on_planning, data.team, existing.id
      );
      if (!data.active) sessions.closeAll(existing.id);
      // Une invitation partie à une adresse corrigée depuis ne doit plus ouvrir le compte
      if (newEmail || !data.active) revokeLinks(existing.id);
    });
    const user = q.userById.get(existing.id);
    audit(req.user.id, 'user_updated', { id: existing.id });
    if (user.role === 'admin' && existing.role !== 'admin') announceNewAdmin(user, req.user);
    if (existing.role === 'admin' && !(user.role === 'admin' && user.active)) reassignPending(ctx);
    if (newEmail && existing.email && existing.role === 'admin') ctx.warnOldAddress(existing, user.email);
    res.json({ user: publicUser(user), warning: newEmail ? sharedEmailWarning(user) : null });
  });

  // Mot de passe provisoire à donner de vive voix (salarié sans e-mail)
  router.post('/users/:id/reset-password', async (req, res) => {
    const user = find(req.params.id);
    const password = passwords.generate();
    const hash = await passwords.hash(password);
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, weak_password = 0 WHERE id = ?').run(hash, user.id);
      revokeLinks(user.id);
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
    const users = db.prepare("SELECT * FROM users WHERE active = 1 AND on_planning = 1 AND must_change_password = 1 AND email IS NOT NULL AND email != '' ORDER BY last_name").all();
    for (const u of users) sendPasswordLink(ctx, u, 'activate', base);
    audit(req.user.id, 'invite_all', { count: users.length });
    res.json({ queued: users.map(fullName) });
  });

  return router;
}

module.exports = { adminUserRoutes };
