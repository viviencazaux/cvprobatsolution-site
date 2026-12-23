'use strict';

// File d'envoi des e-mails : chaque message est enregistré, envoyé un par un, et renvoyé plus tard en cas d'échec
// (serveur injoignable, redémarrage de l'application…). Le journal est consultable dans l'onglet Paramètres.

const fs = require('node:fs');
const path = require('node:path');
const { explainError, classifyError } = require('./mailer');

const MINUTE = 60_000;
const RETRY_DELAYS = [1 * MINUTE, 5 * MINUTE, 30 * MINUTE, 3 * 60 * MINUTE, 12 * 60 * MINUTE];
const KEEP_DAYS = 90;
const LOGO_FILE = path.join(__dirname, '..', '..', 'public', 'img', 'logo-email.png');

function createMailQueue({ db, mailer, log = () => {}, retryDelays = RETRY_DELAYS }) {
  const logo = fs.existsSync(LOGO_FILE)
    ? [{ filename: 'aeroclim.png', content: fs.readFileSync(LOGO_FILE), cid: 'logo-aeroclim', contentType: 'image/png', contentDisposition: 'inline' }]
    : [];
  const q = {
    insert: db.prepare(
      `INSERT INTO emails (user_id, to_email, subject, kind, status, last_error, body_text, body_html, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    next: db.prepare("SELECT * FROM emails WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT 1"),
    nextTime: db.prepare("SELECT MIN(next_attempt_at) AS t FROM emails WHERE status = 'queued'"),
    sent: db.prepare("UPDATE emails SET status = 'sent', sent_at = datetime('now'), attempts = attempts + 1, last_error = NULL, body_text = NULL, body_html = NULL WHERE id = ?"),
    retry: db.prepare('UPDATE emails SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?'),
    failed: db.prepare("UPDATE emails SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?"),
    // Un lien de mot de passe périmé ne doit ni partir, ni rester lisible en base
    wipeSecret: db.prepare("UPDATE emails SET body_text = NULL, body_html = NULL WHERE id = ? AND kind IN ('activate', 'reset')"),
  };
  let running = false;
  let stopped = false;
  let timer = null;
  let pausedUntil = 0;

  function schedule() {
    clearTimeout(timer);
    if (stopped || !mailer?.enabled) return;
    const t = q.nextTime.get().t;
    if (t === null || t === undefined) return;
    const delay = Math.max(50, Math.max(t, pausedUntil) - Date.now());
    timer = setTimeout(drain, Math.min(delay, 60 * MINUTE));
    timer.unref?.();
  }

  async function drain() {
    if (running || stopped || !mailer?.enabled || Date.now() < pausedUntil) return schedule();
    running = true;
    try {
      for (let row = q.next.get(Date.now()); row && !stopped; row = q.next.get(Date.now())) {
        if (row.expires_at && row.expires_at < Date.now()) {
          q.failed.run('Lien expiré avant l’envoi.', row.id);
          q.wipeSecret.run(row.id);
          continue;
        }
        try {
          await mailer.deliver({ to: row.to_email, subject: row.subject, text: row.body_text, html: row.body_html, attachments: row.body_html ? logo : undefined });
          if (stopped) return;
          q.sent.run(row.id);
          log(`[e-mail] envoyé à ${row.to_email} : ${row.subject}`);
        } catch (err) {
          if (stopped) return;
          const kind = classifyError(err);
          const message = explainError(err);
          log(`[e-mail] échec vers ${row.to_email} : ${err.message}`);
          const delay = retryDelays[row.attempts];
          if (kind === 'recipient' || delay === undefined) {
            q.failed.run(message, row.id);
            q.wipeSecret.run(row.id);
          } else {
            q.retry.run(message, Date.now() + delay, row.id);
          }
          // Identifiants refusés ou serveur injoignable : inutile d'essayer les messages suivants tout de suite
          if (kind === 'auth' || kind === 'network') {
            pausedUntil = Date.now() + (retryDelays[0] ?? MINUTE);
            break;
          }
        }
      }
    } finally {
      running = false;
      if (!stopped) schedule();
    }
  }

  return {
    /** Ajoute un e-mail à envoyer. Sans boîte d'envoi configurée, il est seulement noté dans le journal. */
    enqueue({ userId = null, to, subject, text, html = null, kind, ttl = null }) {
      if (!to) return null;
      const enabled = Boolean(mailer?.enabled);
      const info = q.insert.run(
        userId, to, subject, kind, enabled ? 'queued' : 'skipped', enabled ? null : "Envoi d'e-mails non configuré.",
        enabled ? text : null, enabled ? html : null, ttl ? Date.now() + ttl : null
      );
      if (enabled) setImmediate(drain);
      return Number(info.lastInsertRowid);
    },
    /** Envoi immédiat (e-mail de test) : l'erreur éventuelle est transmise à l'appelant. */
    async deliverNow({ userId = null, to, subject, text, html = null, kind }) {
      const id = Number(q.insert.run(userId, to, subject, kind, 'sent', null, null, null, null).lastInsertRowid);
      try {
        await mailer.deliver({ to, subject, text, html, attachments: html ? logo : undefined });
        q.sent.run(id);
      } catch (err) {
        q.failed.run(explainError(err), id);
        throw err;
      }
    },
    /** Relance immédiatement les envois en attente (après correction des paramètres, par exemple). */
    resume() {
      pausedUntil = 0;
      db.prepare("UPDATE emails SET next_attempt_at = 0 WHERE status = 'queued'").run();
      setImmediate(drain);
    },
    /** Remet en file les notifications en échec des 7 derniers jours dont le contenu est encore disponible. */
    retryFailed() {
      const info = db
        .prepare("UPDATE emails SET status = 'queued', attempts = 0, next_attempt_at = 0 WHERE status = 'failed' AND body_text IS NOT NULL AND created_at > datetime('now', '-7 days')")
        .run();
      this.resume();
      return Number(info.changes);
    },
    list(limit = 100) {
      return db
        .prepare(
          `SELECT e.id, e.to_email, e.subject, e.kind, e.status, e.attempts, e.last_error, e.sent_at, e.created_at, u.first_name, u.last_name
           FROM emails e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT ?`
        )
        .all(limit);
    },
    stats() {
      const count = (sql) => db.prepare(sql).get().n;
      const last = db.prepare("SELECT sent_at FROM emails WHERE status = 'sent' ORDER BY sent_at DESC, id DESC LIMIT 1").get();
      const error = db.prepare("SELECT last_error, created_at FROM emails WHERE last_error IS NOT NULL AND status IN ('queued', 'failed') AND created_at > datetime('now', '-7 days') ORDER BY id DESC LIMIT 1").get();
      return {
        queued: count("SELECT COUNT(*) AS n FROM emails WHERE status = 'queued'"),
        failed: count("SELECT COUNT(*) AS n FROM emails WHERE status = 'failed' AND created_at > datetime('now', '-7 days')"),
        lastSentAt: last?.sent_at || null,
        lastError: error?.last_error || null,
      };
    },
    start() {
      stopped = false;
      db.prepare(`DELETE FROM emails WHERE created_at < datetime('now', '-${KEEP_DAYS} days')`).run();
      setImmediate(drain);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    /** Pour les tests : attend que la file soit traitée. */
    async idle(timeout = 5000) {
      const end = Date.now() + timeout;
      const pending = db.prepare("SELECT COUNT(*) AS n FROM emails WHERE status = 'queued' AND next_attempt_at <= ?");
      await new Promise((r) => setImmediate(r));
      while ((running || (pending.get(Date.now()).n > 0 && Date.now() >= pausedUntil)) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    },
  };
}

module.exports = { createMailQueue };
