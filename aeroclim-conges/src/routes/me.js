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
const { publicUser } = require('../context');
const { requireAuth, requireActivated } = require('../session');
const { listPending, teamAbsences } = require('../requests');
const { CREDENTIALS_FILE } = require('../seed');
const { EMAIL_RE } = require('./auth');

function meRoutes(ctx, sessions) {
  const { db, q } = ctx;
  const router = express.Router();

  const pendingFor = (user) =>
    user.role === 'admin'
      ? db
          .prepare("SELECT COUNT(*) AS n FROM leave_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' AND r.user_id != ? AND u.active = 1")
          .get(user.id).n
      : 0;

  // Appelé au démarrage puis régulièrement : répond toujours, même sans connexion.
  router.get('/session', (req, res) => {
    const base = { version: ctx.config.version || '', mailEnabled: Boolean(ctx.mailer?.enabled), today: cal.todayStr() };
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
        pending: listPending(ctx, req.user).slice(0, 4),
        pendingCount: pendingFor(req.user),
        payroll: { month, label: payroll.monthLabel(month), status: payroll.monthStatus(db, month) },
        mail: { enabled: Boolean(ctx.mailer?.enabled), ...(ctx.queue ? ctx.queue.stats() : {}) },
        withoutEmail: count("SELECT COUNT(*) AS n FROM users WHERE active = 1 AND (email IS NULL OR email = '')"),
        neverConnected: count('SELECT COUNT(*) AS n FROM users WHERE active = 1 AND must_change_password = 1'),
        credentialsFile: Boolean(ctx.config.dataDir && fs.existsSync(path.join(ctx.config.dataDir, CREDENTIALS_FILE))),
      };
    }
    res.json(body);
  });

  // ---------- Profil ----------
  router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user), otherSessions: sessions.countOthers(req) }));

  router.patch('/me', requireAuth, requireActivated, (req, res) => {
    const email = String(req.body?.email ?? '').trim();
    if (email && !EMAIL_RE.test(email)) fail(400, 'Adresse e-mail invalide.');
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email || null, req.user.id);
    ctx.audit(req.user.id, 'email_changed');
    res.json({ user: publicUser(q.userById.get(req.user.id)) });
  });

  router.post('/me/password', requireAuth, (req, res) => {
    const current = String(req.body?.current || '').slice(0, 200);
    const next = String(req.body?.password || '');
    // À la première connexion, le mot de passe provisoire vient d'être saisi : on ne le redemande pas
    if (!req.user.must_change_password && !passwords.verify(current, req.user.password_hash)) fail(400, 'Le mot de passe actuel est incorrect.');
    passwords.checkRules(next, req.user);
    if (passwords.verify(next, req.user.password_hash)) fail(400, "Le nouveau mot de passe doit être différent de l'ancien.");
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(passwords.hash(next), req.user.id);
    sessions.closeOthers(req);
    ctx.audit(req.user.id, 'password_changed');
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
