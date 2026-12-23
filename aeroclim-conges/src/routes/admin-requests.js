'use strict';

// Administration : validation des demandes, saisie directe d'absences, export.

const express = require('express');
const crypto = require('node:crypto');
const cal = require('../lib/calendar');
const payroll = require('../payroll');
const leaveTypes = require('../leave-types');
const { fail } = require('../lib/errors');
const { readText } = require('../lib/text');
const { transaction } = require('../db');
const { describeRequest, frDate, frDays, typeLabel, STATUS_LABELS } = require('../lib/format');
const { readRequest, findOverlap, overlapMessage, warningsFor, insertRequest, listPending, REQUEST_COLUMNS, REQUEST_JOINS } = require('../requests');
const { buildSheet, sendWorkbook } = require('../excel/style');
const { mailRows, announceRequest, cancelOwnRequest, canCancelOwn } = require('./requests');

const DECISIONS = {
  approved: { subject: 'Vos congés sont acceptés', title: 'Votre demande est acceptée' },
  refused: { subject: 'Votre demande de congés est refusée', title: 'Votre demande est refusée' },
  cancelled: { subject: 'Votre absence est annulée', title: 'Votre absence est annulée' },
};

function adminRequestRoutes(ctx) {
  const { db, q, notify, audit, defaultValidators, requestValidators, fullName } = ctx;
  const router = express.Router();

  router.get('/requests/pending', (req, res) => res.json(listPending(ctx, req.user)));

  function search(query) {
    const where = [];
    const params = [];
    if (query.status) where.push('r.status = ?') && params.push(String(query.status));
    if (query.user_id) where.push('r.user_id = ?') && params.push(Number(query.user_id));
    if (query.type) where.push('r.type = ?') && params.push(String(query.type));
    if (/^\d{4}$/.test(query.year || '')) where.push('r.start_date <= ? AND r.end_date >= ?') && params.push(`${query.year}-12-31`, `${query.year}-01-01`);
    return db
      .prepare(`SELECT ${REQUEST_COLUMNS} ${REQUEST_JOINS} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.start_date DESC, u.last_name, r.id DESC LIMIT 5000`)
      .all(...params);
  }

  router.get('/requests', (req, res) => res.json(search(req.query)));

  router.get('/requests/export.xlsx', async (req, res) => {
    const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : cal.todayStr().slice(0, 4);
    const settings = leaveTypes.leaveSettings(db);
    const rows = search({ ...req.query, year }).sort((a, b) => a.last_name.localeCompare(b.last_name, 'fr') || a.first_name.localeCompare(b.first_name, 'fr') || a.start_date.localeCompare(b.start_date));
    const buffer = await buildSheet({
      sheetName: `Absences ${year}`,
      title: `AEROCLIM – Absences ${year}`,
      subtitle: `${rows.length} demande${rows.length > 1 ? 's' : ''} – congés payés comptés en jours ${settings.cpDayMode === 'ouvrables' ? 'ouvrables (lundi au samedi)' : 'ouvrés (lundi au vendredi)'}`,
      totals: false,
      autoFilter: true,
      columns: [
        { key: 'last_name', header: 'Nom', width: 18 },
        { key: 'first_name', header: 'Prénom', width: 16 },
        { key: 'type', header: "Type d'absence", width: 23 },
        { key: 'start', header: 'Début', width: 20 },
        { key: 'end', header: 'Fin', width: 20 },
        { key: 'days', header: 'Jours comptés', width: 10, num: '0.0' },
        { key: 'status', header: 'Statut', width: 12 },
        { key: 'decided_by_name', header: 'Traitée par', width: 22 },
        { key: 'comment', header: 'Commentaire du salarié', width: 34, wrap: true },
        { key: 'admin_comment', header: 'Commentaire de l’administration', width: 34, wrap: true },
        { key: 'created', header: 'Demandée le', width: 13 },
      ],
      rows: rows.map((r) => ({
        ...r,
        type: typeLabel(r.type),
        start: frDate(r.start_date) + (r.start_period === 'pm' ? ' après-midi' : ''),
        end: frDate(r.end_date) + (r.end_period === 'am' ? ' matin' : ''),
        status: STATUS_LABELS[r.status].replace(/^./, (c) => c.toUpperCase()),
        created: frDate(cal.parisDay(r.created_at)),
      })),
    });
    audit(req.user.id, 'requests_exported', { year });
    sendWorkbook(res, buffer, `absences-aeroclim-${year}.xlsx`);
  });

  function closedWarning(input) {
    const months = payroll.closedMonths(db, input.start_date, input.end_date);
    return months.length ? `La paie de ${months.join(' et ')} est déjà clôturée : rouvrez le mois pour tenir compte de ce changement.` : null;
  }

  router.post('/requests/:id/decide', (req, res) => {
    const r = q.requestById.get(Number(req.params.id));
    if (!r) fail(404, 'Demande introuvable.');
    const decision = String(req.body?.decision || '');
    const comment = readText(req.body?.comment, 500);
    if (!DECISIONS[decision]) fail(400, 'Décision invalide.');
    if (r.user_id === req.user.id) fail(403, 'Vous ne pouvez pas traiter votre propre demande : un autre administrateur doit la valider.');
    if (decision === 'cancelled' && r.status !== 'approved') fail(400, 'Seule une absence acceptée peut être annulée.');
    if (decision !== 'cancelled' && r.status !== 'pending') fail(409, `Cette demande a déjà été traitée (${STATUS_LABELS[r.status]}).`);
    if (decision === 'refused' && !comment) fail(400, 'Précisez le motif du refus : il est transmis au salarié.');
    db.prepare("UPDATE leave_requests SET status = ?, admin_comment = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(decision, comment || null, req.user.id, r.id);
    audit(req.user.id, `request_${decision}`, { id: r.id });

    const employee = q.userById.get(r.user_id);
    const by = fullName(req.user);
    const label = STATUS_LABELS[decision];
    const rows = mailRows(db, r).filter(([k]) => k !== 'Commentaire');
    const suffix = comment ? ` Commentaire : « ${comment} »` : '';
    notify(employee, {
      message: `Votre demande est ${label} par ${by} : ${describeRequest(r)}.${suffix}`,
      link: '#/mes-demandes',
      subject: DECISIONS[decision].subject,
      mail: {
        title: DECISIONS[decision].title,
        paragraphs: [decision === 'approved' ? `${by} a accepté votre demande. Votre absence apparaît dans le planning de l'équipe.` : decision === 'refused' ? `${by} a refusé votre demande.` : `${by} a annulé cette absence.`],
        rows: [...rows, [decision === 'refused' ? 'Motif du refus' : 'Commentaire', comment]],
        buttonLabel: 'Voir mes demandes',
      },
    });
    // Prévient l'autre valideur que la demande est traitée
    for (const v of requestValidators(r)) {
      if (v.id === req.user.id) continue;
      notify(v, {
        message: `La demande de ${fullName(employee)} (${describeRequest(r)}) est ${label} par ${by}.${suffix}`,
        link: '#/admin/demandes',
        subject: `Demande de ${fullName(employee)} ${label}`,
        mail: {
          title: `Demande de ${fullName(employee)} ${label}`,
          paragraphs: [`${by} a traité cette demande. Il n'y a rien à faire de votre côté.`],
          rows: [['Salarié', fullName(employee)], ...rows, ['Commentaire', comment]],
          buttonLabel: 'Voir les demandes',
        },
      });
    }
    res.json({ request: q.requestById.get(r.id), warning: decision === 'refused' ? null : closedWarning(r) });
  });

  /**
   * Saisie directe d'une absence par un administrateur (arrêt maladie, fermeture de l'entreprise…) : acceptée d'office.
   * Une ou plusieurs personnes ; celles qui ont déjà une demande sur la période sont laissées de côté et signalées.
   * Personne ne valide sa propre absence : si l'administrateur fait partie du groupe, la sienne part en validation.
   */
  router.post('/requests', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : [req.body?.user_id]).map(Number))].filter(Boolean);
    if (!ids.length) fail(400, 'Choisissez au moins une personne.');
    if (ids.length > 500) fail(400, 'Trop de personnes sélectionnées.');
    const input = readRequest(db, req.body);
    const people = ids.map((id) => q.userById.get(id)).filter((u) => u?.active);
    if (!people.length) fail(404, 'Salarié introuvable.');
    if (people.length === 1 && people[0].id === req.user.id) fail(403, 'Pour vous-même, passez par « Nouvelle demande » : un autre administrateur doit la valider.');
    const batchId = people.length > 1 ? crypto.randomUUID() : null;
    const { primary, backup } = defaultValidators(req.user);
    const created = [];
    const skipped = [];
    let own = null;
    transaction(db, () => {
      for (const person of people) {
        const overlap = findOverlap(db, person.id, input);
        if (overlap) skipped.push({ user_id: person.id, name: fullName(person), reason: overlapMessage(overlap) });
        else if (person.id !== req.user.id) created.push({ person, request: insertRequest(db, person.id, input, { status: 'approved', decidedBy: req.user.id, createdBy: req.user.id, batchId }) });
        else if (primary) own = insertRequest(db, person.id, input, { validatorId: primary.id, backupValidatorId: backup?.id, createdBy: person.id, batchId });
        else skipped.push({ user_id: person.id, name: fullName(person), reason: 'Votre propre absence doit être validée par un autre administrateur, et il n’y en a pas.' });
      }
    });
    if (!created.length && !own && skipped.length === 1) fail(409, skipped[0].reason);
    if (created.length) audit(req.user.id, 'request_created_by_admin', { ids: created.map((c) => c.request.id), batch: batchId });
    if (own) {
      audit(req.user.id, 'request_created', { id: own.id, validator_id: primary.id, backup_validator_id: backup?.id || null });
      announceRequest(ctx, req.user, own, primary, backup);
    }
    for (const { person, request } of created) {
      notify(person, {
        message: `Une absence a été enregistrée pour vous par ${fullName(req.user)} : ${describeRequest(request)}.`,
        link: '#/mes-demandes',
        subject: 'Une absence est enregistrée pour vous',
        mail: { title: 'Une absence est enregistrée pour vous', paragraphs: [`${fullName(req.user)} a enregistré cette absence. Vous n'avez rien à faire.`], rows: mailRows(db, request), buttonLabel: 'Voir mes demandes' },
      });
    }
    res.status(201).json({
      created: created.map((c) => ({ ...c.request, name: fullName(c.person) })),
      own: own ? { ...own, validator: fullName(primary) } : null,
      skipped,
      batchId,
      warnings: warningsFor(input),
      warning: created.length ? closedWarning(input) : null,
    });
  });

  // Annule en une fois une absence enregistrée pour plusieurs personnes
  router.post('/batches/:id/cancel', (req, res) => {
    const rows = db.prepare("SELECT * FROM leave_requests WHERE batch_id = ? AND status IN ('approved', 'pending')").all(String(req.params.id));
    if (!rows.length) fail(404, 'Aucune absence à annuler.');
    // Pour soi-même, la règle habituelle s'applique : une absence acceptée et commencée ne s'annule pas seul
    const own = rows.find((r) => r.user_id === req.user.id);
    const others = rows.filter((r) => r !== own);
    const keepOwn = Boolean(own) && !canCancelOwn(own);
    if (keepOwn && !others.length) fail(400, 'Votre absence a déjà commencé : un autre administrateur doit l’annuler.');
    transaction(db, () => {
      const cancel = db.prepare("UPDATE leave_requests SET status = 'cancelled', decided_by = ?, decided_at = datetime('now') WHERE id = ?");
      for (const r of others) cancel.run(req.user.id, r.id);
      if (own && !keepOwn) cancelOwnRequest(ctx, req.user, own);
    });
    if (others.length) audit(req.user.id, 'batch_cancelled', { batch: req.params.id, count: others.length });
    for (const r of others) {
      notify(q.userById.get(r.user_id), {
        message: `L'absence enregistrée pour vous est annulée par ${fullName(req.user)} : ${describeRequest(r)}.`,
        link: '#/mes-demandes',
        subject: DECISIONS.cancelled.subject,
        mail: { title: DECISIONS.cancelled.title, paragraphs: [`${fullName(req.user)} a annulé cette absence.`], rows: mailRows(db, r), buttonLabel: 'Voir mes demandes' },
      });
    }
    const approved = rows.find((r) => r.status === 'approved' && !(keepOwn && r === own));
    res.json({
      cancelled: rows.length - (keepOwn ? 1 : 0),
      days: frDays(rows[0].days),
      warning: approved ? closedWarning(approved) : null,
      ownKept: keepOwn,
    });
  });

  return router;
}

module.exports = { adminRequestRoutes };
