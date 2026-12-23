'use strict';

// Saisie mensuelle des éléments variables de paie (repas, absences, heures sup, primes…).

const cal = require('./lib/calendar');
const { fail } = require('./lib/errors');
const { readText } = require('./lib/text');
const { fullName } = require('./lib/names');
const { frNumber } = require('./lib/format');
const { LEAVE_TYPES, LEAVE_TYPE_MAP, leaveSettings, countDays, unitFor } = require('./leave-types');
const { buildSheet, COLORS } = require('./excel/style');

const ABSENCE_FIELDS = LEAVE_TYPES.map((t) => ({ field: `abs_${t.code}`, code: t.code, label: t.label }));

// Champs saisis par l'administrateur : [nom, libellé, maximum]
const NUMERIC_FIELDS = [
  ['meals', 'Paniers repas', 31],
  ['overtime_25', 'Heures sup. 25 %', 200],
  ['overtime_50', 'Heures sup. 50 %', 200],
  ['bonus_amount', 'Primes (€)', 100000],
  ['travel_days', 'Grands déplacements (jours)', 31],
  ['trip_count', 'Indemnités trajet (nb)', 31],
  ['advance', 'Acompte (€)', 100000],
  ...ABSENCE_FIELDS.map((a) => [a.field, `Absence – ${a.label} (j)`, 31]),
];

// Textes libres : [nom, longueur maximale]
const TEXT_FIELDS = [['bonus_label', 200], ['absence_details', 1000], ['comment', 500]];

const round2 = (n) => Math.round(n * 100) / 100;

function monthBounds(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

const frShort = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;

const monthStatus = (db, month) => db.prepare('SELECT status FROM payroll_months WHERE month = ?').get(month)?.status || 'draft';

/** Mois clôturés recouverts par une période (pour prévenir quand une absence arrive après la clôture). */
function closedMonths(db, from, to) {
  return db
    .prepare("SELECT month FROM payroll_months WHERE status = 'closed' AND month >= ? AND month <= ? ORDER BY month")
    .all(from.slice(0, 7), to.slice(0, 7))
    .map((r) => monthLabel(r.month));
}

/** Jours du mois où la personne fait partie de l'entreprise : elle a pu arriver ou partir en cours de mois. */
function presence(user, month) {
  const { from, to } = monthBounds(month);
  return {
    from: user.hire_date > from ? user.hire_date : from,
    to: user.departure_date && user.departure_date < to ? user.departure_date : to,
  };
}

/** Absences acceptées d'un salarié sur le mois, ventilées par type, dans l'unité de chaque type. */
function computeAbsences(db, user, month, settings = leaveSettings(db)) {
  const { from, to } = presence(user, month);
  const rows = db
    .prepare(
      `SELECT * FROM leave_requests WHERE user_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?
       ORDER BY start_date`
    )
    .all(user.id, to, from);
  const byType = Object.fromEntries(LEAVE_TYPES.map((t) => [t.code, 0]));
  let workdaysOff = 0; // jours ouvrés d'absence (lundi → vendredi), pour le calcul des paniers repas
  const details = [];
  for (const r of rows) {
    // On ne garde que la partie de l'absence comprise dans le mois
    const start = r.start_date < from ? from : r.start_date;
    const end = r.end_date > to ? to : r.end_date;
    const startPeriod = start === r.start_date ? r.start_period : 'full';
    const endPeriod = end === r.end_date ? r.end_period : 'full';
    const days = countDays(settings, r.type, start, end, startPeriod, endPeriod);
    workdaysOff += cal.countWorkingDays(start, end, startPeriod, endPeriod);
    if (!days) continue;
    byType[r.type] = round2((byType[r.type] || 0) + days);
    const label = LEAVE_TYPE_MAP[r.type]?.label || r.type;
    const range = start === end ? `le ${frShort(start)}${startPeriod === 'pm' ? ' ap.-midi' : endPeriod === 'am' ? ' matin' : ''}` : `du ${frShort(start)} au ${frShort(end)}`;
    const unit = unitFor(settings, r.type) === 'ouvrables' ? 'j ouvrables' : 'j';
    details.push(`${label} ${range} (${frNumber(days)} ${unit})`);
  }
  return { byType, workdaysOff: round2(workdaysOff), details: details.join(' ; ') };
}

function workingDaysInMonth(month) {
  const { from, to } = monthBounds(month);
  return cal.countWorkingDays(from, to);
}

/** Valeurs proposées par défaut pour un salarié qui n'a pas encore été saisi. */
function defaultEntry(user, month, { byType, details, workdaysOff }) {
  const { from, to } = presence(user, month);
  const worked = (from > to ? 0 : cal.countWorkingDays(from, to)) - workdaysOff;
  const entry = {
    meals: Math.max(0, Math.floor(worked)),
    overtime_25: 0,
    overtime_50: 0,
    bonus_amount: 0,
    bonus_label: '',
    travel_days: 0,
    trip_count: 0,
    advance: 0,
    absence_details: details,
    comment: '',
  };
  for (const a of ABSENCE_FIELDS) entry[a.field] = byType[a.code] || 0;
  return entry;
}

/** Contrôle les cases reçues. Celles qui sont absentes ne sont pas modifiées. */
function readFields(input) {
  const out = {};
  for (const [field, label, max] of NUMERIC_FIELDS) {
    const raw = input?.[field];
    if (raw === undefined) continue;
    const value = raw === '' || raw === null ? 0 : Number(String(raw).slice(0, 30).replace(/\s/g, '').replace(',', '.'));
    if (!Number.isFinite(value) || value < 0 || value > max) fail(400, `Valeur invalide pour « ${label} » (entre 0 et ${max}).`);
    out[field] = round2(value);
  }
  for (const [field, max] of TEXT_FIELDS) {
    if (input?.[field] !== undefined) out[field] = readText(input[field], max);
  }
  return out;
}

/** Colonnes d'absence affichées : types utilisés dans l'entreprise, plus ceux qui ont une valeur ce mois-ci. */
function absenceColumns(db, rows) {
  const enabled = leaveSettings(db).enabledTypes;
  return ABSENCE_FIELDS.filter((a) => enabled.includes(a.code) || rows.some((r) => Number(r.entry[a.field]) > 0)).map((a) => a.code);
}

/**
 * Salariés à afficher pour un mois : présents dans l'entreprise à un moment du mois, plus ceux qui ont déjà une saisie,
 * sauf les personnes retirées du planning et de la paie.
 * Un mois clôturé est figé : seules les lignes enregistrées à la clôture restent.
 */
function employeesOf(db, month, closed) {
  const { from, to } = monthBounds(month);
  const saved = 'EXISTS (SELECT 1 FROM payroll_entries e WHERE e.user_id = u.id AND e.month = ?)';
  if (closed) return db.prepare(`SELECT * FROM users u WHERE ${saved} ORDER BY u.last_name, u.first_name`).all(month);
  return db
    .prepare(
      `SELECT * FROM users u
       WHERE u.on_planning = 1
         AND (${saved} OR ((u.hire_date IS NULL OR u.hire_date <= ?) AND (u.departure_date >= ? OR (u.departure_date IS NULL AND u.active = 1))))
       ORDER BY u.last_name, u.first_name`
    )
    .all(month, to, from);
}

/** Données du mois : une ligne par salarié (saisie enregistrée ou valeurs proposées). */
function getMonth(db, month) {
  const meta = db
    .prepare(
      `SELECT p.*, u.first_name, u.last_name FROM payroll_months p LEFT JOIN users u ON u.id = p.closed_by WHERE p.month = ?`
    )
    .get(month);
  const { from, to } = monthBounds(month);
  const closed = meta?.status === 'closed';
  // Le décompte des congés payés d'un mois clôturé ne suit pas un changement de réglage ultérieur
  const settings = leaveSettings(db);
  if (closed && meta.cp_unit) settings.cpDayMode = meta.cp_unit;
  const saved = Object.fromEntries(
    db.prepare('SELECT * FROM payroll_entries WHERE month = ?').all(month).map((e) => [e.user_id, e])
  );
  const rows = employeesOf(db, month, closed).map((u) => {
    const computed = computeAbsences(db, u, month, settings);
    const entry = saved[u.id] || defaultEntry(u, month, computed);
    // Signale les écarts entre la saisie et les congés acceptés dans l'application
    const differs = Boolean(saved[u.id]) && ABSENCE_FIELDS.some((a) => round2(entry[a.field]) !== round2(computed.byType[a.code] || 0));
    return {
      user: { id: u.id, first_name: u.first_name, last_name: u.last_name, active: Boolean(u.active), departure_date: u.departure_date },
      saved: Boolean(saved[u.id]),
      entry,
      computed,
      differs,
    };
  });
  return {
    month,
    label: monthLabel(month),
    from,
    to,
    workingDays: workingDaysInMonth(month),
    status: meta?.status || 'draft',
    closed_by: meta?.closed_by ? fullName(meta) : null,
    closed_at: meta?.closed_at || null,
    absenceColumns: absenceColumns(db, rows),
    cpUnit: settings.cpDayMode,
    rows,
  };
}

const ENTRY_FIELDS = [...NUMERIC_FIELDS.map(([f]) => f), ...TEXT_FIELDS.map(([f]) => f)];

/**
 * Enregistre des lignes, case par case : seules les cases reçues changent, pour que deux personnes puissent
 * travailler sur le même mois sans effacer la saisie de l'autre. Renvoie les lignes telles qu'enregistrées.
 */
function saveEntries(db, month, entries, userId) {
  const upsert = db.prepare(
    `INSERT INTO payroll_entries (month, user_id, ${ENTRY_FIELDS.join(', ')}, updated_by, updated_at)
     VALUES (?, ?, ${ENTRY_FIELDS.map(() => '?').join(', ')}, ?, datetime('now'))
     ON CONFLICT (month, user_id) DO UPDATE SET ${ENTRY_FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')},
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  );
  const userById = db.prepare('SELECT * FROM users WHERE id = ?');
  const savedEntry = db.prepare('SELECT * FROM payroll_entries WHERE month = ? AND user_id = ?');
  const settings = leaveSettings(db);
  const saved = [];
  for (const raw of entries) {
    const user = userById.get(Number(raw?.user_id) || 0);
    if (!user) continue;
    let changes;
    try {
      changes = readFields(raw);
    } catch (err) {
      fail(400, `${fullName(user)} : ${err.message}`);
    }
    const current = savedEntry.get(month, user.id) || defaultEntry(user, month, computeAbsences(db, user, month, settings));
    const entry = { ...current, ...changes };
    upsert.run(month, user.id, ...ENTRY_FIELDS.map((f) => entry[f] ?? null), userId);
    saved.push(savedEntry.get(month, user.id));
  }
  return saved;
}

/** Clôture : les valeurs proposées des lignes jamais modifiées sont enregistrées telles quelles, et le mois est figé. */
function closeMonth(db, month, userId) {
  const untouched = getMonth(db, month).rows.filter((r) => !r.saved).map((r) => ({ user_id: r.user.id }));
  saveEntries(db, month, untouched, userId);
  // Le mois est figé tel qu'il est affiché : une ancienne saisie pour une personne retirée de la paie n'y revient pas
  db.prepare('DELETE FROM payroll_entries WHERE month = ? AND user_id IN (SELECT id FROM users WHERE on_planning = 0)').run(month);
  db.prepare(
    `INSERT INTO payroll_months (month, status, closed_by, closed_at, cp_unit) VALUES (?, 'closed', ?, datetime('now'), ?)
     ON CONFLICT (month) DO UPDATE SET status = 'closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at, cp_unit = excluded.cp_unit`
  ).run(month, userId, leaveSettings(db).cpDayMode);
}

function reopenMonth(db, month) {
  db.prepare("UPDATE payroll_months SET status = 'draft', closed_by = NULL, closed_at = NULL, cp_unit = NULL WHERE month = ?").run(month);
}

const frDate = (s) => s.split('-').reverse().join('/');

/** Fichier Excel du mois, prêt à transmettre au cabinet de paie. */
function buildWorkbook(data) {
  const closed = data.status === 'closed';
  return buildSheet({
    sheetName: `Paie ${data.month}`,
    title: `AEROCLIM – Éléments variables de paie – ${data.label}`,
    subtitle:
      `Période du ${frDate(data.from)} au ${frDate(data.to)} – ${data.workingDays} jours ouvrés` +
      (closed ? ` – Saisie clôturée par ${data.closed_by || '?'}` : ' – Saisie non clôturée (provisoire)'),
    subtitleColor: closed ? COLORS.green : COLORS.red,
    columns: [
      { key: 'last_name', header: 'Nom', width: 18 },
      { key: 'first_name', header: 'Prénom', width: 16 },
      { key: 'meals', header: 'Paniers repas', width: 10, num: 'General' },
      ...ABSENCE_FIELDS.filter((a) => data.absenceColumns.includes(a.code)).map((a) => ({
        key: a.field,
        header: a.code === 'cp' && data.cpUnit === 'ouvrables' ? 'Congés payés (j ouvrables)' : `${a.label} (j)`,
        width: a.code === 'autre' ? 16 : 12,
        num: '0.0',
      })),
      { key: 'absence_details', header: 'Détail des absences', width: 42, wrap: true },
      { key: 'overtime_25', header: 'H. sup. 25 %', width: 10, num: '0.00' },
      { key: 'overtime_50', header: 'H. sup. 50 %', width: 10, num: '0.00' },
      { key: 'bonus_amount', header: 'Primes (€)', width: 11, num: '#,##0.00 €' },
      { key: 'bonus_label', header: 'Motif prime', width: 20, wrap: true },
      { key: 'travel_days', header: 'Grands dépl. (j)', width: 10, num: 'General' },
      { key: 'trip_count', header: 'Indemn. trajet (nb)', width: 10, num: 'General' },
      { key: 'advance', header: 'Acompte (€)', width: 11, num: '#,##0.00 €' },
      { key: 'comment', header: 'Observations', width: 30, wrap: true },
    ],
    rows: data.rows.map((r) => ({ ...r.entry, last_name: r.user.last_name, first_name: r.user.first_name })),
  });
}

module.exports = { monthBounds, monthLabel, monthStatus, closedMonths, getMonth, saveEntries, closeMonth, reopenMonth, buildWorkbook };
