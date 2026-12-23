'use strict';

// Demandes d'absence : contrôles, enregistrement, recherche.

const cal = require('./lib/calendar');
const leaveTypes = require('./leave-types');
const { fail } = require('./lib/errors');
const { readText } = require('./lib/text');
const { describePeriod, describeRequest } = require('./lib/format');

/** Vérifie une demande reçue du navigateur et calcule le nombre de jours. */
function readRequest(db, body) {
  const type = String(body?.type || '');
  const start_date = String(body?.start_date || '');
  const end_date = String(body?.end_date || start_date);
  const start_period = body?.start_period === 'pm' ? 'pm' : 'full';
  const end_period = body?.end_period === 'am' ? 'am' : 'full';
  const comment = readText(body?.comment, 500);
  const settings = leaveTypes.leaveSettings(db);
  if (!leaveTypes.LEAVE_TYPE_MAP[type]) fail(400, "Type d'absence invalide.");
  if (!settings.enabledTypes.includes(type)) fail(400, "Ce type d'absence n'est pas utilisé dans l'entreprise.");
  const from = cal.parseDate(start_date);
  const to = cal.parseDate(end_date);
  const plausible = (d) => d && d.getUTCFullYear() >= 2020 && d.getUTCFullYear() <= 2100;
  if (!plausible(from) || !plausible(to)) fail(400, 'Dates invalides.');
  if (end_date < start_date) fail(400, 'La date de fin doit être postérieure à la date de début.');
  if ((to - from) / 86400000 > 366) fail(400, 'Une demande ne peut pas dépasser un an.');
  const days = leaveTypes.countDays(settings, type, start_date, end_date, start_period, end_period);
  const unit = leaveTypes.unitFor(settings, type);
  if (days <= 0) fail(400, `La période choisie ne contient aucun jour ${unit === 'ouvrables' ? 'ouvrable' : 'ouvré'}.`);
  return { type, start_date, end_date, start_period, end_period, comment, days, unit };
}

/** Position d'une absence en demi-journées (matin = pair, après-midi = impair). */
function halfDayRange(r) {
  const day = (s) => (cal.parseDate(s).getTime() / 86400000) * 2;
  return [day(r.start_date) + (r.start_period === 'pm' ? 1 : 0), day(r.end_date) + (r.end_period === 'am' ? 0 : 1)];
}

/** Demande en attente ou acceptée de la même personne qui recouvre déjà cette période. */
function findOverlap(db, userId, input) {
  const [bs, be] = halfDayRange(input);
  return db
    .prepare("SELECT * FROM leave_requests WHERE user_id = ? AND status IN ('pending', 'approved') AND start_date <= ? AND end_date >= ?")
    .all(userId, input.end_date, input.start_date)
    .find((r) => {
      const [as, ae] = halfDayRange(r);
      return as <= be && bs <= ae;
    });
}

const overlapMessage = (r) => `Cette période recouvre une demande déjà enregistrée : ${describeRequest(r)}.`;

/** Remarques non bloquantes (les droits à congés sont gérés par la caisse CIBTP : pas de contrôle de solde). */
function warningsFor(input) {
  const list = [];
  if (input.start_date < cal.todayStr() && input.type !== 'maladie') list.push('La demande porte sur des dates passées.');
  return list;
}

function insertRequest(db, userId, input, extra = {}) {
  const info = db
    .prepare(
      `INSERT INTO leave_requests (user_id, type, start_date, start_period, end_date, end_period, days, comment, status,
         validator_id, backup_validator_id, decided_by, decided_at, created_by, batch_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE datetime('now') END, ?, ?)`
    )
    .run(
      userId, input.type, input.start_date, input.start_period, input.end_date, input.end_period, input.days, input.comment || null,
      extra.status || 'pending', extra.validatorId || null, extra.backupValidatorId || null, extra.decidedBy || null, extra.decidedBy || null,
      extra.createdBy || null, extra.batchId || null
    );
  return db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(info.lastInsertRowid);
}

/**
 * Absences de l'équipe sur une période. Seuls les administrateurs (et la personne elle-même) voient le motif ;
 * les demandes en attente ne sont visibles que d'eux.
 */
function teamAbsences(db, from, to, { viewer, includePending = false }) {
  const isAdmin = viewer.role === 'admin';
  return db
    .prepare(
      `SELECT r.id, r.user_id, r.type, r.start_date, r.start_period, r.end_date, r.end_period, r.days, r.status, u.first_name, u.last_name
       FROM leave_requests r JOIN users u ON u.id = r.user_id
       WHERE u.active = 1 AND u.on_planning = 1 AND r.start_date <= ? AND r.end_date >= ? AND r.status IN ('approved', 'pending')
       ORDER BY u.last_name, u.first_name, r.start_date`
    )
    .all(to, from)
    .filter((r) => r.status === 'approved' || (includePending && (isAdmin || r.user_id === viewer.id)))
    .map(({ first_name, last_name, days, ...r }) => {
      const visible = isAdmin || r.user_id === viewer.id;
      return { ...r, name: `${first_name} ${last_name}`, type: visible ? r.type : 'absence', ...(visible ? { days } : {}) };
    });
}

/**
 * Coéquipiers absents en même temps, à la demi-journée près. C'est une alerte : elle ne bloque jamais la demande.
 * Les demandes encore en attente ne sont signalées qu'aux administrateurs, comme sur le planning.
 */
function teammatesAway(db, user, input, { includePending = false } = {}) {
  if (!user.team) return [];
  const [bs, be] = halfDayRange(input);
  return db
    .prepare(
      `SELECT r.user_id, r.start_date, r.start_period, r.end_date, r.end_period, r.status, u.first_name || ' ' || u.last_name AS name
       FROM leave_requests r JOIN users u ON u.id = r.user_id
       WHERE u.team = ? AND u.id != ? AND u.active = 1 AND u.on_planning = 1 AND r.start_date <= ? AND r.end_date >= ?
         AND (r.status = 'approved' OR (r.status = 'pending' AND ?)) ORDER BY r.start_date, u.last_name`
    )
    .all(user.team, user.id, input.end_date, input.start_date, includePending ? 1 : 0)
    .filter((r) => {
      const [as, ae] = halfDayRange(r);
      return as <= be && bs <= ae;
    });
}

/** « Alice BERNARD, absence acceptée du … au … ; Karim PETIT, demande en attente du … au … » */
const describeTeammates = (list) =>
  list.map((r) => `${r.name}, ${r.status === 'pending' ? 'demande en attente' : 'absence acceptée'} ${describePeriod(r)}`).join(' ; ');

const REQUEST_COLUMNS = `r.*, u.first_name, u.last_name, u.username, u.team,
  d.first_name || ' ' || d.last_name AS decided_by_name,
  v.first_name || ' ' || v.last_name AS validator_name,
  b.first_name || ' ' || b.last_name AS backup_validator_name,
  c.first_name || ' ' || c.last_name AS created_by_name`;
const REQUEST_JOINS = `FROM leave_requests r JOIN users u ON u.id = r.user_id
  LEFT JOIN users d ON d.id = r.decided_by LEFT JOIN users v ON v.id = r.validator_id
  LEFT JOIN users b ON b.id = r.backup_validator_id LEFT JOIN users c ON c.id = r.created_by`;

/** Demandes à valider, celles adressées à cet administrateur en premier, avec les collègues déjà absents. */
function listPending(ctx, viewer) {
  const { db } = ctx;
  return db
    .prepare(
      `SELECT ${REQUEST_COLUMNS} ${REQUEST_JOINS} WHERE r.status = 'pending' AND u.active = 1
       ORDER BY CASE WHEN r.user_id = ? THEN 3 WHEN r.validator_id = ? THEN 0 WHEN r.backup_validator_id = ? THEN 1 ELSE 2 END, r.start_date, r.id`
    )
    .all(viewer.id, viewer.id, viewer.id)
    .map((r) => {
      const teammates = teammatesAway(db, { id: r.user_id, team: r.team }, r, { includePending: true });
      return {
        ...r,
        warnings: warningsFor(r),
        teammates,
        others: teamAbsences(db, r.start_date, r.end_date, { viewer })
          .filter((a) => a.user_id !== r.user_id && !teammates.some((t) => t.user_id === a.user_id))
          .map(({ user_id, name, start_date, end_date }) => ({ user_id, name, start_date, end_date })),
      };
    });
}

module.exports = {
  readRequest, findOverlap, overlapMessage, warningsFor, insertRequest, teamAbsences, teammatesAway, describeTeammates, listPending, REQUEST_COLUMNS, REQUEST_JOINS,
};
