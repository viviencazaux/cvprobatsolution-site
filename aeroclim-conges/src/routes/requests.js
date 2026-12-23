'use strict';

// Demandes d'absence côté salarié, et planning partagé.

const express = require('express');
const cal = require('../lib/calendar');
const payroll = require('../payroll');
const leaveTypes = require('../leave-types');
const { createLimiter } = require('../lib/rate-limit');
const { fail } = require('../lib/errors');
const { describeRequest, describePeriod, frDays, typeLabel } = require('../lib/format');
const { requireAuth, requireActivated } = require('../session');
const { readRequest, findOverlap, overlapMessage, warningsFor, insertRequest, teamAbsences, teammatesAway, describeTeammates, REQUEST_COLUMNS, REQUEST_JOINS } = require('../requests');

const unitLabel = (unit) => (unit === 'ouvrables' ? 'ouvrables' : 'ouvrés');

/** Détails d'une demande présentés dans les e-mails. */
function mailRows(db, r) {
  const unit = leaveTypes.unitFor(leaveTypes.leaveSettings(db), r.type);
  return [
    ["Type d'absence", typeLabel(r.type)],
    ['Période', describePeriod(r).replace(/^./, (c) => c.toUpperCase())],
    ['Durée', `${frDays(r.days)} (jours ${unitLabel(unit)})`],
    ['Commentaire', r.comment],
  ];
}

/** Prévient les deux valideurs et le salarié qu'une demande vient d'être posée. */
function announceRequest(ctx, user, request, primary, backup) {
  const { db, notify, fullName } = ctx;
  const name = fullName(user);
  const what = describeRequest(request);
  const rows = mailRows(db, request);
  const comment = request.comment ? ` Commentaire : « ${request.comment} »` : '';
  const away = teammatesAway(db, user, request, { includePending: true });
  const alert = away.length ? ` Attention, même équipe (${user.team}) : ${describeTeammates(away)}.` : '';
  const alertRow = [`Alerte équipe ${user.team}`, describeTeammates(away)];
  notify(primary, {
    message: `${name} demande : ${what}. À valider en priorité par vous.${alert}${comment}`,
    link: '#/admin/demandes',
    subject: `À valider : congés de ${name}`,
    mail: {
      title: `Demande de ${name} à valider`,
      paragraphs: [`${name} vient de poser une demande. Vous êtes la personne choisie en priorité pour y répondre.`],
      rows: [['Salarié', name], alertRow, ...rows, ['Second valideur', backup ? fullName(backup) : '']],
      buttonLabel: 'Répondre à la demande',
    },
  });
  if (backup) {
    notify(backup, {
      message: `${name} demande : ${what}. ${fullName(primary)} répond en priorité, vous êtes second valideur.${alert}${comment}`,
      link: '#/admin/demandes',
      subject: `Pour information : congés de ${name} (second valideur)`,
      mail: {
        title: `Demande de ${name}`,
        paragraphs: [`${name} vient de poser une demande. ${fullName(primary)} doit y répondre en priorité ; vous pouvez le faire en cas d'absence.`],
        rows: [['Salarié', name], alertRow, ...rows, ['Valideur prioritaire', fullName(primary)]],
        buttonLabel: 'Voir la demande',
      },
    });
  }
  notify(user, {
    message: `Votre demande a bien été envoyée : ${what}. Valideur prioritaire : ${fullName(primary)}${backup ? `, second valideur : ${fullName(backup)}` : ''}.`,
    link: '#/mes-demandes',
    subject: 'Votre demande de congés est envoyée',
    mail: {
      title: 'Votre demande est envoyée',
      paragraphs: ['Votre demande a bien été transmise. Vous recevrez un e-mail dès qu’elle sera traitée.'],
      rows: [...rows, ['Valideur prioritaire', fullName(primary)], ['Second valideur', backup ? fullName(backup) : '']],
      buttonLabel: 'Suivre ma demande',
    },
  });
}

/**
 * Demandes en attente adressées à quelqu'un qui ne valide plus les congés (retiré des valideurs, parti, redevenu salarié) :
 * elles passent aux valideurs habituels. Le nouveau valideur prioritaire est prévenu, en un seul message.
 */
function reassignPending(ctx, { quiet = false } = {}) {
  const { db, q, notify, validatorsFor, fullName } = ctx;
  const update = db.prepare('UPDATE leave_requests SET validator_id = ?, backup_validator_id = ? WHERE id = ?');
  const pending = db
    .prepare(
      `SELECT r.*, u.first_name, u.last_name FROM leave_requests r JOIN users u ON u.id = r.user_id
       WHERE r.status = 'pending' AND r.validator_id IS NOT NULL AND u.active = 1 ORDER BY r.start_date, r.id`
    )
    .all();
  const received = {}; // nouveau valideur prioritaire → demandes qui lui reviennent
  for (const r of pending) {
    const possible = validatorsFor({ id: r.user_id });
    const still = (id) => possible.find((a) => a.id === id);
    if (!possible.length || (still(r.validator_id) && (!r.backup_validator_id || still(r.backup_validator_id)))) continue;
    const primary = still(r.validator_id) || possible[0];
    const kept = still(r.backup_validator_id);
    // Le second valideur choisi reste second, sauf s'il devient prioritaire ; sans second au départ, on n'en ajoute pas
    const backup = !r.backup_validator_id ? null : kept && kept !== primary ? kept : possible.find((a) => a !== primary);
    update.run(primary.id, backup?.id || null, r.id);
    if (primary.id !== r.validator_id) (received[primary.id] ||= []).push(r);
  }
  if (quiet) return;
  for (const [id, list] of Object.entries(received)) {
    const one = list.length === 1;
    const heading = one ? `Demande de ${fullName(list[0])} à valider` : `${list.length} demandes à valider`;
    const why = `${one ? 'Elle vous revient' : 'Elles vous reviennent'} : la personne choisie au départ ne valide plus les congés.`;
    notify(q.userById.get(Number(id)), {
      message: one ? `${fullName(list[0])} demande : ${describeRequest(list[0])}. ${why}` : `${heading}. ${why}`,
      link: '#/admin/demandes',
      subject: heading,
      mail: { title: heading, paragraphs: [why], rows: list.slice(0, 30).map((r) => [fullName(r), describeRequest(r)]), buttonLabel: one ? 'Répondre à la demande' : 'Répondre aux demandes' },
    });
  }
}

/** Une absence acceptée et déjà commencée ne s'annule plus soi-même : l'administration doit le faire. */
const canCancelOwn = (r) => r.status === 'pending' || (r.status === 'approved' && r.start_date > cal.todayStr());

/** Annulation d'une demande par la personne elle-même : les valideurs sont prévenus. */
function cancelOwnRequest(ctx, user, r) {
  const { db, notify, audit, requestValidators, fullName } = ctx;
  db.prepare("UPDATE leave_requests SET status = 'cancelled' WHERE id = ?").run(r.id);
  audit(user.id, 'request_cancelled', { id: r.id });
  const name = fullName(user);
  const rows = mailRows(db, r);
  // Une absence déjà comptée dans une paie clôturée demande une correction
  const months = r.status === 'approved' ? payroll.closedMonths(db, r.start_date, r.end_date) : [];
  const toFix = months.length ? `La paie de ${months.join(' et ')} est déjà clôturée : rouvrez le mois pour tenir compte de cette annulation.` : '';
  for (const v of requestValidators(r)) {
    notify(v, {
      message: `${name} a annulé sa demande : ${describeRequest(r)}.${toFix && ` ${toFix}`}`,
      link: toFix ? '#/admin/paie' : '#/admin/demandes',
      subject: `Annulation : congés de ${name}`,
      mail: {
        title: `${name} annule sa demande`,
        paragraphs: [toFix || "Il n'y a rien à faire de votre côté."],
        rows: [['Salarié', name], ...rows],
        buttonLabel: toFix ? 'Ouvrir la saisie de paie' : 'Voir les demandes',
      },
    });
  }
  notify(user, {
    message: `Vous avez annulé votre demande : ${describeRequest(r)}.`,
    link: '#/mes-demandes',
    subject: 'Votre demande de congés est annulée',
    mail: { title: 'Votre demande est annulée', paragraphs: ["L'annulation est enregistrée et les valideurs sont prévenus."], rows, buttonLabel: 'Voir mes demandes' },
  });
}

function requestRoutes(ctx) {
  const { db, q, audit, validatorsFor, defaultValidators, fullName } = ctx;
  const router = express.Router();
  // Chaque demande envoie trois e-mails : au-delà de ce nombre, ce n'est plus un usage normal
  const perPerson = createLimiter({ max: 30, windowMs: 60 * 60_000, message: "Vous avez envoyé beaucoup de demandes en peu de temps. Réessayez dans une heure, ou voyez avec l'administration." });
  router.use(['/requests', '/validators', '/planning'], requireAuth, requireActivated);

  router.get('/validators', (req, res) => {
    const { primary, backup } = defaultValidators(req.user);
    res.json({
      validators: validatorsFor(req.user).map((a) => ({ id: a.id, name: fullName(a) })),
      defaultPrimary: primary?.id || null,
      defaultBackup: backup?.id || null,
    });
  });

  /** Valideur prioritaire et second valideur choisis dans les menus déroulants. */
  function readValidators(user, body) {
    const list = validatorsFor(user);
    if (!list.length) fail(400, 'Aucun administrateur disponible pour valider la demande.');
    const byId = (id) => list.find((a) => a.id === Number(id));
    const primary = body?.validator_id ? byId(body.validator_id) : list[0];
    if (!primary) fail(400, 'Valideur prioritaire invalide.');
    let backup = null;
    if (body?.backup_validator_id) {
      backup = byId(body.backup_validator_id);
      if (!backup) fail(400, 'Second valideur invalide.');
    } else if (body?.backup_validator_id === undefined && defaultValidators(user).backup) {
      backup = list.find((a) => a.id !== primary.id) || null;
    }
    if (backup?.id === primary.id) fail(400, 'Choisissez deux valideurs différents.');
    return { primary, backup };
  }

  // Aperçu pendant la saisie : jours décomptés, remarques, collègues déjà absents
  router.post('/requests/preview', (req, res) => {
    const isAdmin = req.user.role === 'admin';
    const target = isAdmin && req.body?.user_id ? q.userById.get(Number(req.body.user_id)) : req.user;
    if (!target) fail(404, 'Salarié introuvable.');
    const input = readRequest(db, req.body);
    const overlap = req.body?.ignore_overlap ? null : findOverlap(db, target.id, input);
    // Saisie pour plusieurs personnes à la fois (fermeture…) : l'alerte d'équipe n'a pas de sens
    const teammates = req.body?.ignore_overlap ? [] : teammatesAway(db, target, input, { includePending: isAdmin });
    const colleagues = teamAbsences(db, input.start_date, input.end_date, { viewer: req.user }).filter((a) => a.user_id !== target.id && !teammates.some((t) => t.user_id === a.user_id));
    res.json({
      days: input.days,
      unit: input.unit,
      blocking: Boolean(overlap),
      warnings: [...(overlap ? [overlapMessage(overlap)] : []), ...warningsFor(input)],
      team: target.team,
      teammates,
      colleagues: colleagues.map(({ user_id, name, start_date, end_date }) => ({ user_id, name, start_date, end_date })),
    });
  });

  router.get('/requests/mine', (req, res) => {
    res.json(db.prepare(`SELECT ${REQUEST_COLUMNS} ${REQUEST_JOINS} WHERE r.user_id = ? ORDER BY r.start_date DESC, r.id DESC`).all(req.user.id));
  });

  router.post('/requests', (req, res) => {
    const input = readRequest(db, req.body);
    const overlap = findOverlap(db, req.user.id, input);
    if (overlap) fail(409, overlapMessage(overlap));
    const { primary, backup } = readValidators(req.user, req.body);
    perPerson.take(req.user.id);
    const created = insertRequest(db, req.user.id, input, { validatorId: primary.id, backupValidatorId: backup?.id, createdBy: req.user.id });
    audit(req.user.id, 'request_created', { id: created.id, validator_id: primary.id, backup_validator_id: backup?.id || null });
    announceRequest(ctx, req.user, created, primary, backup);
    res.status(201).json({ request: created, warnings: warningsFor(input) });
  });

  router.post('/requests/:id/cancel', (req, res) => {
    const r = q.requestById.get(Number(req.params.id));
    if (!r || r.user_id !== req.user.id) fail(404, 'Demande introuvable.');
    if (!['pending', 'approved'].includes(r.status)) fail(400, 'Cette demande ne peut plus être annulée.');
    if (!canCancelOwn(r)) fail(400, "Cette absence a déjà commencé : contactez l'administration pour l'annuler.");
    cancelOwnRequest(ctx, req.user, r);
    res.json({ ok: true });
  });

  // ---------- Planning partagé ----------
  router.get('/planning', (req, res) => {
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    if (!cal.parseDate(from) || !cal.parseDate(to) || to < from || cal.parseDate(to) - cal.parseDate(from) > 400 * 86400000) fail(400, 'Période invalide.');
    const holidays = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      for (const [date, label] of Object.entries(cal.frenchHolidays(y))) if (date >= from && date <= to) holidays.push({ date, label });
    }
    res.json({
      today: cal.todayStr(),
      events: teamAbsences(db, from, to, { viewer: req.user, includePending: true }),
      users: db.prepare('SELECT id, first_name, last_name FROM users WHERE active = 1 AND on_planning = 1 ORDER BY last_name, first_name').all(),
      holidays: holidays.sort((a, b) => a.date.localeCompare(b.date)),
    });
  });

  return router;
}

module.exports = { requestRoutes, mailRows, announceRequest, reassignPending, cancelOwnRequest, canCancelOwn };
