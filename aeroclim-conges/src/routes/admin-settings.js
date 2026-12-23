'use strict';

// Administration : paramètres, e-mails, sauvegardes, journal d'activité.

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../lib/calendar');
const backup = require('../backup');
const leaveTypes = require('../leave-types');
const { fail } = require('../lib/errors');
const { isEmail, readText } = require('../lib/text');
const { explainError, normalizeSettings } = require('../mail/mailer');
const { renderMail } = require('../mail/templates');
const { CREDENTIALS_FILE } = require('../seed');
const { describeRequest } = require('../lib/format');
const { monthLabel } = require('../payroll');
const { transaction } = require('../db');
const { reassignPending } = require('./requests');

const AUDIT_LABELS = {
  login: 'Connexion',
  account_activated: 'Première connexion, mot de passe créé',
  password_changed: 'Mot de passe changé',
  password_reset_by_link: 'Mot de passe changé avec un lien reçu par e-mail',
  activation_link_sent: 'Lien de première connexion envoyé',
  reset_link_sent: 'Lien de nouveau mot de passe envoyé',
  email_changed: 'Adresse e-mail modifiée',
  request_created: 'Demande envoyée',
  request_cancelled: 'Demande ou absence annulée',
  request_approved: 'Demande acceptée',
  request_refused: 'Demande refusée',
  request_created_by_admin: 'Absence saisie directement',
  batch_cancelled: 'Absence collective annulée',
  requests_exported: 'Export Excel des absences',
  user_created: 'Compte créé',
  user_updated: 'Fiche modifiée',
  password_reset: 'Mot de passe provisoire créé',
  invite_all: 'Invitations envoyées',
  payroll_saved: 'Saisie de paie enregistrée',
  payroll_closed: 'Paie clôturée',
  payroll_reopened: 'Paie rouverte',
  payroll_exported: 'Export Excel de la paie',
  settings_updated: 'Paramètres modifiés',
  settings_delivered: 'Réglages livrés avec la mise à jour',
  mail_settings_updated: "Boîte d'envoi réglée",
  mail_settings_cleared: "Boîte d'envoi effacée",
  mail_test_sent: 'E-mail de test envoyé',
  credentials_file_deleted: 'Fichier des mots de passe provisoires supprimé',
  backup_downloaded: 'Sauvegarde téléchargée',
  admin_created_cli: 'Administrateur créé depuis le poste',
  user_departed: 'Compte fermé à la date de sortie',
  address_ready: 'Adresse définitive en service',
  balance_adjusted: 'Correction de solde (ancienne version)',
  balance_adjustment_deleted: 'Correction de solde supprimée (ancienne version)',
};

const DELIVERED = { requested_access_only: 'compte retiré du planning et de la paie', requested_validators: 'choix des valideurs', requested_details: 'adresses e-mail et équipes des salariés', requested_team: "changement d'équipe d'un salarié", requested_mailbox: "adresse d'envoi" };

function adminSettingsRoutes(ctx) {
  const { db, q, mailer, queue, settings, audit, config, fullName } = ctx;
  const router = express.Router();
  const credentialsFile = config.dataDir ? path.join(config.dataDir, CREDENTIALS_FILE) : null;

  function currentSettings() {
    const { primary, backup: second } = ctx.defaultValidators({ id: 0 });
    // Ceux qui valident d'abord, dans l'ordre proposé aux salariés
    const admins = q.admins.all().sort((a, b) => b.can_validate - a.can_validate || (b.id === primary?.id) - (a.id === primary?.id) || (b.id === second?.id) - (a.id === second?.id));
    return {
      admins: admins.map((a) => ({ id: a.id, name: fullName(a), email: a.email, canValidate: Boolean(a.can_validate) })),
      defaultValidator: primary?.id || null,
      defaultBackup: second?.id || null,
      appUrl: ctx.appUrl(),
      address: ctx.address.describe(),
      ...leaveTypes.leaveSettings(db),
      leaveTypes: leaveTypes.LEAVE_TYPES.map((t) => ({ code: t.code, label: t.label })),
    };
  }

  router.get('/settings', (_req, res) => res.json(currentSettings()));

  /** Qui valide les demandes (validators), et qui est présélectionné pour les salariés (defaultValidator, defaultBackup). */
  function saveValidators(body) {
    const current = currentSettings();
    const chosen = Array.isArray(body.validators) ? body.validators.map(Number) : current.admins.filter((a) => a.canValidate).map((a) => a.id);
    const validators = current.admins.map((a) => a.id).filter((id) => chosen.includes(id));
    if (!validators.length) fail(400, 'Gardez au moins une personne pour valider les demandes.');
    const primary = Number(body.defaultValidator ?? current.defaultValidator) || null;
    const second = Number(body.defaultBackup ?? current.defaultBackup) || null;
    if (!validators.includes(primary)) fail(400, 'Le valideur prioritaire doit être une personne qui valide les demandes.');
    if (second && !validators.includes(second)) fail(400, 'Le second valideur doit être une personne qui valide les demandes.');
    if (primary === second) fail(400, 'Choisissez deux valideurs différents.');
    transaction(db, () => {
      for (const a of current.admins) db.prepare('UPDATE users SET can_validate = ? WHERE id = ?').run(validators.includes(a.id) ? 1 : 0, a.id);
      settings.set('default_validator_id', primary);
      settings.set('default_backup_validator_id', second || '');
      reassignPending(ctx);
    });
  }

  // Seuls les champs reçus sont modifiés
  router.put('/settings', (req, res) => {
    const body = req.body || {};
    const has = (k) => body[k] !== undefined;
    if (has('validators') || has('defaultValidator') || has('defaultBackup')) saveValidators(body);
    if (has('appUrl')) {
      if (ctx.address.describe().fixed) fail(400, "Cette adresse est fixée par l'installation du serveur.");
      const url = readText(body.appUrl, 300).replace(/\/+$/, '');
      if (url && !/^https?:\/\/[^\s/]+$/.test(url)) fail(400, "Adresse de l'application invalide (exemple : https://conges.aeroclim.fr).");
      settings.set('app_url', url);
    }
    if (has('cpDayMode')) {
      if (!['ouvrables', 'ouvres'].includes(body.cpDayMode)) fail(400, 'Mode de décompte invalide.');
      settings.set('cp_day_mode', body.cpDayMode);
    }
    if (Array.isArray(body.disabledTypes)) {
      settings.set('disabled_types', body.disabledTypes.filter((c) => leaveTypes.LEAVE_TYPE_MAP[c] && c !== 'cp').join(','));
    }
    audit(req.user.id, 'settings_updated', { fields: Object.keys(body) });
    res.json(currentSettings());
  });

  // Vérifie tout de suite si l'adresse définitive répond, sans attendre le prochain contrôle automatique
  router.post('/address/check', async (_req, res) => res.json({ ready: await ctx.address.check(), address: ctx.address.describe() }));

  // ---------- Boîte d'envoi ----------
  const mailbox = () => ({ enabled: Boolean(mailer?.enabled), source: mailer?.source || null, settings: mailer?.publicSettings?.() || null, stats: queue?.stats() || null });

  router.get('/mail-settings', (_req, res) => res.json(mailbox()));

  router.put('/mail-settings', (req, res) => {
    const s = normalizeSettings({
      host: readText(req.body?.host, 201).toLowerCase(),
      port: Number(req.body?.port),
      secure: Boolean(req.body?.secure),
      user: readText(req.body?.user, 201),
      password: String(req.body?.password || '').slice(0, 500),
      from: readText(req.body?.from, 200),
    });
    if (!/^[a-z0-9.-]+$/i.test(s.host)) fail(400, 'Serveur SMTP invalide (exemple : ssl0.ovh.net).');
    if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) fail(400, 'Port invalide (465 ou 587 en général).');
    if (s.user && !isEmail(s.user) && !/^[\w.-]{1,200}$/.test(s.user)) fail(400, "Adresse de la boîte d'envoi invalide.");
    if (/[\r\n]/.test(s.from)) fail(400, "Nom d'expéditeur invalide.");
    if (mailer.needsPassword(s)) fail(400, "Vous avez changé d'adresse ou de serveur : saisissez aussi le mot de passe de cette boîte.");
    mailer.saveSettings(s);
    queue?.resume();
    audit(req.user.id, 'mail_settings_updated', { host: s.host, port: s.port, user: s.user });
    res.json(mailbox());
  });

  router.delete('/mail-settings', (req, res) => {
    mailer.clearSettings();
    audit(req.user.id, 'mail_settings_cleared');
    res.json(mailbox());
  });

  // Envoi immédiat, pour afficher tout de suite le résultat ou la cause de l'échec
  router.post('/test-email', async (req, res) => {
    const to = readText(req.body?.to || req.user.email, 201);
    if (!to) fail(400, 'Indiquez une adresse de destination pour le test.');
    if (!isEmail(to)) fail(400, 'Adresse de destination invalide.');
    if (!mailer?.enabled) {
      fail(400, ctx.mailState().address ? "Il manque le mot de passe de la boîte d'envoi : saisissez-le et enregistrez, puis refaites le test." : "L'envoi d'e-mails n'est pas encore configuré : remplissez les paramètres et enregistrez-les d'abord.");
    }
    const { text, html } = renderMail({
      title: "L'envoi d'e-mails fonctionne",
      firstName: '',
      paragraphs: ["Ce message de test confirme que l'application de gestion des congés AEROCLIM peut envoyer ses notifications."],
      rows: [['Envoyé depuis', mailer.publicSettings?.()?.user || ''], ['Demandé par', fullName(req.user)]],
    });
    try {
      await queue.deliverNow({ userId: req.user.id, to, subject: 'Test – AEROCLIM Congés', text, html, kind: 'test' });
    } catch (err) {
      fail(400, explainError(err));
    }
    queue.resume();
    audit(req.user.id, 'mail_test_sent', { to });
    res.json({ ok: true, to });
  });

  router.get('/emails', (req, res) => res.json({ stats: queue.stats(), list: queue.list(Math.min(300, Number(req.query.limit) || 100)) }));
  router.post('/emails/retry', (_req, res) => res.json({ requeued: queue.retryFailed() }));

  // ---------- État de l'application ----------
  router.get('/status', (req, res) => {
    const count = (sql) => db.prepare(sql).get().n;
    const backups = config.dataDir ? backup.listBackups(config.dataDir) : [];
    res.json({
      version: config.version || '',
      https: req.secure,
      appUrl: ctx.appUrl(),
      address: ctx.address.describe(),
      mail: ctx.mailState(),
      users: {
        active: count('SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_planning = 1'),
        withEmail: count("SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_planning = 1 AND email IS NOT NULL AND email != ''"),
        connected: count('SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_planning = 1 AND must_change_password = 0'),
      },
      backups: {
        count: backups.length,
        last: backups.at(-1)?.slice(7, 17) || null,
        lastDownload: db.prepare("SELECT MAX(created_at) AS t FROM audit_log WHERE action = 'backup_downloaded'").get().t,
      },
      credentialsFile: Boolean(credentialsFile && fs.existsSync(credentialsFile)),
    });
  });

  router.delete('/credentials-file', (req, res) => {
    if (credentialsFile) fs.rmSync(credentialsFile, { force: true });
    audit(req.user.id, 'credentials_file_deleted');
    res.json({ ok: true });
  });

  router.get('/backup', (req, res) => {
    const file = backup.exportCopy(db);
    audit(req.user.id, 'backup_downloaded');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="sauvegarde-aeroclim-conges-${cal.todayStr()}.db"`);
    res.send(file);
  });

  // ---------- Journal d'activité ----------
  /** Précise sur qui ou quoi porte une action du journal. */
  function auditSubject({ action, details }) {
    if (!details) return null;
    if (/^request_/.test(action)) {
      const ids = details.ids || [details.id];
      const r = q.requestById.get(Number(ids[0]) || 0);
      if (!r) return null;
      return ids.length > 1 ? `${ids.length} personnes, ${describeRequest(r)}` : `${fullName(q.userById.get(r.user_id))}, ${describeRequest(r)}`;
    }
    if (/^(user_|password_reset$)/.test(action) && details.id) return fullName(q.userById.get(Number(details.id) || 0)) || null;
    if (/^payroll_/.test(action)) return monthLabel(details.month);
    if (action === 'mail_test_sent') return details.to;
    if (action === 'invite_all') return `${details.count ?? details.sent ?? 0} e-mail(s)`;
    if (action === 'batch_cancelled') return `${details.count} personnes`;
    if (action === 'requests_exported') return String(details.year);
    if (action === 'admin_created_cli') return details.username;
    if (action === 'address_ready') return details.url;
    if (action === 'settings_delivered') return DELIVERED[Object.keys(details)[0].split(':')[0]] || null;
    return null;
  }

  router.get('/audit', (req, res) => {
    const rows = db
      .prepare(
        `SELECT a.id, a.action, a.details, a.created_at, u.first_name || ' ' || u.last_name AS name
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?`
      )
      .all(Math.min(500, Number(req.query.limit) || 200));
    res.json(
      rows.map((r) => {
        const details = r.details ? JSON.parse(r.details) : null;
        return { id: r.id, action: r.action, created_at: r.created_at, name: r.name, label: AUDIT_LABELS[r.action] || r.action, subject: auditSubject({ action: r.action, details }) };
      })
    );
  });

  return router;
}

module.exports = { adminSettingsRoutes };
