'use strict';

// Espace personnel : session, accueil, profil, notifications.

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../lib/calendar');
const passwords = require('../lib/passwords');
const leaveTypes = require('../leave-types');
const payroll = require('../payroll');
const { fail } = require('../lib/errors');
const { isEmail, readText } = require('../lib/text');
const { createLimiter } = require('../lib/rate-limit');
const { transaction } = require('../db');
const { publicUser } = require('../context');
const { requireAuth, requireActivated } = require('../session');
const { listPending, teamAbsences } = require('../requests');
const { CREDENTIALS_FILE } = require('../seed');

function meRoutes(ctx, sessions) {
  const { db, q } = ctx;
  const router = express.Router();

  // Un administrateur qui ne valide pas les congés n'est concerné que par les demandes qu'on lui a adressées, faute d'un autre valideur
  const isFor = (r, user) => Boolean(user.can_validate) || [r.validator_id, r.backup_validator_id].includes(user.id);
  const pendingFor = (user) =>
    user.role === 'admin'
      ? db
          .prepare("SELECT r.* FROM leave_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' AND r.user_id != ? AND u.active = 1")
          .all(user.id)
          .filter((r) => isFor(r, user)).length
      : 0;

  // Appelé au démarrage puis régulièrement : répond toujours, même sans connexion.
  router.get('/session', (req, res) => {
    const origin = `${req.protocol}://${req.host}`;
    if (req.user?.role === 'admin') ctx.address.seenAt(origin);
    // « moveTo » : adresse définitive à proposer à qui utilise encore l'adresse provisoire
    const base = { version: ctx.config.version || '', mailEnabled: Boolean(ctx.mailer?.enabled), today: cal.todayStr(), moveTo: ctx.address.betterThan(origin) };
    if (!req.user) return res.json({ ...base, user: null });
    const last = db.prepare('SELECT id, message FROM notifications WHERE user_id = ? AND is_read = 0 ORDER BY id DESC LIMIT 1').get(req.user.id);
    res.json({
      ...base,
      user: publicUser(req.user),
      unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0').get(req.user.id).n,
      lastNotification: last || null,
      pendingToReview: pendingFor(req.user),
      types: leaveTypes.describeTypes(db),
      leaveSettings: leaveTypes.leaveSettings(db),
    });
  });

  // ---------- Accueil ----------
  router.get('/home', requireAuth, requireActivated, (req, res) => {
    const today = cal.todayStr();
    const year = Number(req.query.year) || Number(today.slice(0, 4));
    const isAdmin = req.user.role === 'admin';
    const upcoming = db
      .prepare(
        `SELECT r.*, v.first_name || ' ' || v.last_name AS validator_name FROM leave_requests r LEFT JOIN users v ON v.id = r.validator_id
         WHERE r.user_id = ? AND r.status IN ('approved', 'pending') AND r.end_date >= ? ORDER BY r.start_date, r.id LIMIT 20`
      )
      .all(req.user.id, today);
    // Semaine en cours (ou la suivante si on est le week-end), du lundi au vendredi
    const now = cal.parseDate(today);
    const dow = now.getUTCDay();
    const monday = cal.addDays(now, dow === 6 ? 2 : dow === 0 ? 1 : 1 - dow);
    const week = teamAbsences(db, cal.formatDate(monday), cal.formatDate(cal.addDays(monday, 4)), { viewer: req.user });
    const days = [0, 1, 2, 3, 4].map((i) => {
      const date = cal.formatDate(cal.addDays(monday, i));
      return {
        date,
        holiday: cal.frenchHolidays(Number(date.slice(0, 4)))[date] || null,
        absent: week.filter((a) => a.start_date <= date && a.end_date >= date).map(({ id, user_id, name, type, start_date, end_date }) => ({ id, user_id, name, type, start_date, end_date })),
      };
    });
    const body = { today, year, counters: leaveTypes.computeCounters(db, req.user, year), upcoming, week: days };
    if (isAdmin) {
      const month = today.slice(0, 7);
      const count = (sql) => db.prepare(sql).get().n;
      body.admin = {
        pending: listPending(ctx, req.user).filter((r) => isFor(r, req.user)).slice(0, 4),
        pendingCount: pendingFor(req.user),
        payroll: { month, label: payroll.monthLabel(month), status: payroll.monthStatus(db, month) },
        mail: ctx.mailState(),
        withoutEmail: count("SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_planning = 1 AND (email IS NULL OR email = '')"),
        neverConnected: count('SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_planning = 1 AND must_change_password = 1'),
        credentialsFile: Boolean(ctx.config.dataDir && fs.existsSync(path.join(ctx.config.dataDir, CREDENTIALS_FILE))),
      };
    }
    res.json(body);
  });

  // ---------- Profil ----------
  router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user), otherSessions: sessions.countOthers(req) }));

  // Changer d'adresse ou de mot de passe demande le mot de passe actuel : une session laissée ouverte ne suffit pas.
  const confirmations = createLimiter({ max: 8, windowMs: 15 * 60_000, message: 'Trop d’essais avec un mauvais mot de passe. Réessayez dans 15 minutes.' });
  async function confirmPassword(user, password) {
    confirmations.take(user.id);
    if (!(await passwords.verify(String(password || '').slice(0, 200), user.password_hash))) fail(400, 'Le mot de passe actuel est incorrect.');
    confirmations.reset(user.id);
  }

  router.patch('/me', requireAuth, requireActivated, async (req, res) => {
    const { user } = req;
    const email = readText(req.body?.email, 201) || null;
    if (email && !isEmail(email)) fail(400, 'Adresse e-mail invalide.');
    if (email === user.email) return res.json({ user: publicUser(user) });
    await confirmPassword(user, req.body?.password);
    // L'adresse sert aussi à se connecter : prendre celle d'un collègue l'empêcherait d'utiliser la sienne
    if (email && q.usersByEmail.all(email).some((u) => u.id !== user.id)) fail(409, "Cette adresse est déjà utilisée par un autre compte. Voyez avec l'administration.");
    transaction(db, () => {
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, user.id);
      ctx.revokeLinks(user.id);
    });
    ctx.audit(user.id, 'email_changed');
    if (user.email) ctx.warnOldAddress(user, email);
    res.json({ user: publicUser(q.userById.get(user.id)) });
  });

  router.post('/me/password', requireAuth, async (req, res) => {
    const { user } = req;
    const next = String(req.body?.password || '');
    // À la première connexion, le mot de passe provisoire vient d'être saisi : on ne le redemande pas
    if (!user.must_change_password) await confirmPassword(user, req.body?.current);
    passwords.checkRules(next, user);
    if (await passwords.verify(next, user.password_hash)) fail(400, "Le nouveau mot de passe doit être différent de l'ancien.");
    const hash = await passwords.hash(next);
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, weak_password = 0 WHERE id = ?').run(hash, user.id);
      ctx.revokeLinks(user.id);
      sessions.closeOthers(req);
    });
    ctx.audit(user.id, 'password_changed');
    res.json({ ok: true });
  });

  router.post('/me/sessions/close-others', requireAuth, (req, res) => res.json({ closed: sessions.closeOthers(req) }));

  // ---------- Notifications ----------
  router.get('/notifications', requireAuth, (req, res) =>
    res.json(db.prepare('SELECT id, message, link, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 60').all(req.user.id))
  );
  router.post('/notifications/read-all', requireAuth, (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
    res.json({ ok: true });
  });
  router.post('/notifications/:id/read', requireAuth, (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { meRoutes };
