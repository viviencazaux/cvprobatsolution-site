'use strict';

// Saisie mensuelle des éléments variables de paie (repas, absences, heures sup, primes…).

const path = require('node:path');
const fs = require('node:fs');
const ExcelJS = require('exceljs');

const LOGO_FILE = path.join(__dirname, '..', 'public', 'img', 'logo.png');
const cal = require('./calendar');
const { LEAVE_TYPES, LEAVE_TYPE_MAP, leaveSettings, countDays, unitFor } = require('./balances');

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

/** Absences acceptées d'un salarié sur le mois, en jours ouvrés, ventilées par type. */
function computeAbsences(db, userId, month) {
  const { from, to } = monthBounds(month);
  const rows = db
    .prepare(
      `SELECT * FROM leave_requests WHERE user_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?
       ORDER BY start_date`
    )
    .all(userId, to, from);
  const settings = leaveSettings(db);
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
    details.push(`${label} ${range} (${String(days).replace('.', ',')} ${unit})`);
  }
  return { byType, workdaysOff: round2(workdaysOff), details: details.join(' ; ') };
}

function workingDaysInMonth(month) {
  const { from, to } = monthBounds(month);
  return cal.countWorkingDays(from, to);
}

/** Valeurs proposées par défaut pour un salarié qui n'a pas encore été saisi. */
function defaultEntry(db, user, month) {
  const { byType, details, workdaysOff } = computeAbsences(db, user.id, month);
  const totalAbs = workdaysOff;
  let worked = workingDaysInMonth(month) - totalAbs;
  // Prorata pour une entrée en cours de mois
  const { from, to } = monthBounds(month);
  if (user.hire_date && user.hire_date > from) {
    worked = user.hire_date > to ? 0 : cal.countWorkingDays(user.hire_date, to) - totalAbs;
  }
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

function sanitizeEntry(input) {
  const out = {};
  for (const [field, label, max] of NUMERIC_FIELDS) {
    const raw = input?.[field];
    const value = raw === '' || raw === null || raw === undefined ? 0 : Number(String(raw).replace(',', '.'));
    if (!Number.isFinite(value) || value < 0 || value > max) {
      const err = new Error(`Valeur invalide pour « ${label} ».`);
      err.status = 400;
      throw err;
    }
    out[field] = round2(value);
  }
  out.bonus_label = String(input?.bonus_label || '').trim().slice(0, 200);
  out.absence_details = String(input?.absence_details || '').trim().slice(0, 1000);
  out.comment = String(input?.comment || '').trim().slice(0, 500);
  return out;
}

/** Colonnes d'absence affichées : types utilisés dans l'entreprise, plus ceux qui ont une valeur ce mois-ci. */
function absenceColumns(db, rows) {
  const enabled = leaveSettings(db).enabledTypes;
  return ABSENCE_FIELDS.filter((a) => enabled.includes(a.code) || rows.some((r) => Number(r.entry[a.field]) > 0)).map((a) => a.code);
}

/** Données du mois : une ligne par salarié (saisie enregistrée ou valeurs proposées). */
function getMonth(db, month) {
  const meta = db
    .prepare(
      `SELECT p.*, u.first_name, u.last_name FROM payroll_months p LEFT JOIN users u ON u.id = p.closed_by WHERE p.month = ?`
    )
    .get(month);
  const { from, to } = monthBounds(month);
  const users = db
    .prepare(
      `SELECT * FROM users u
       WHERE (u.active = 1 AND (u.hire_date IS NULL OR u.hire_date <= ?))
          OR EXISTS (SELECT 1 FROM payroll_entries e WHERE e.user_id = u.id AND e.month = ?)
       ORDER BY u.last_name, u.first_name`
    )
    .all(to, month);
  const saved = Object.fromEntries(
    db.prepare('SELECT * FROM payroll_entries WHERE month = ?').all(month).map((e) => [e.user_id, e])
  );
  const rows = users.map((u) => {
    const computed = computeAbsences(db, u.id, month);
    const entry = saved[u.id] || defaultEntry(db, u, month);
    // Signale les écarts entre la saisie et les congés acceptés dans l'application
    const differs = Boolean(saved[u.id]) && ABSENCE_FIELDS.some((a) => round2(entry[a.field]) !== round2(computed.byType[a.code] || 0));
    return {
      user: { id: u.id, first_name: u.first_name, last_name: u.last_name, active: Boolean(u.active) },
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
    closed_by: meta?.closed_by ? `${meta.first_name} ${meta.last_name}` : null,
    closed_at: meta?.closed_at || null,
    absenceColumns: absenceColumns(db, rows),
    cpUnit: leaveSettings(db).cpDayMode,
    rows,
  };
}

function saveEntries(db, month, entries, userId) {
  const stmt = db.prepare(
    `INSERT INTO payroll_entries (month, user_id, meals, overtime_25, overtime_50, bonus_amount, bonus_label, travel_days,
        trip_count, advance, abs_cp, abs_rtt, abs_maladie, abs_familial, abs_sans_solde, abs_autre, absence_details, comment,
        updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (month, user_id) DO UPDATE SET
        meals = excluded.meals, overtime_25 = excluded.overtime_25, overtime_50 = excluded.overtime_50,
        bonus_amount = excluded.bonus_amount, bonus_label = excluded.bonus_label, travel_days = excluded.travel_days,
        trip_count = excluded.trip_count, advance = excluded.advance, abs_cp = excluded.abs_cp, abs_rtt = excluded.abs_rtt,
        abs_maladie = excluded.abs_maladie, abs_familial = excluded.abs_familial, abs_sans_solde = excluded.abs_sans_solde,
        abs_autre = excluded.abs_autre, absence_details = excluded.absence_details, comment = excluded.comment,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  );
  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  for (const raw of entries) {
    const uid = Number(raw?.user_id);
    if (!userExists.get(uid)) continue;
    const e = sanitizeEntry(raw);
    stmt.run(month, uid, e.meals, e.overtime_25, e.overtime_50, e.bonus_amount, e.bonus_label || null, e.travel_days,
      e.trip_count, e.advance, e.abs_cp, e.abs_rtt, e.abs_maladie, e.abs_familial, e.abs_sans_solde, e.abs_autre,
      e.absence_details || null, e.comment || null, userId);
  }
}

/** Fichier Excel du mois, prêt à transmettre au cabinet de paie. */
async function buildWorkbook(data) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AEROCLIM – Gestion des congés';
  wb.created = new Date();
  const ws = wb.addWorksheet(`Paie ${data.month}`, {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    views: [{ state: 'frozen', xSplit: 2, ySplit: 5 }],
  });

  const columns = [
    { key: 'last_name', header: 'Nom', width: 18 },
    { key: 'first_name', header: 'Prénom', width: 16 },
    { key: 'meals', header: 'Paniers repas', width: 10, num: '0' },
    ...ABSENCE_FIELDS.filter((a) => (data.absenceColumns || ABSENCE_FIELDS.map((x) => x.code)).includes(a.code)).map((a) => ({
      key: a.field,
      header: a.code === 'cp' && data.cpUnit === 'ouvrables' ? 'Congés payés (j ouvrables)' : `${a.label} (j)`,
      width: 11,
      num: '0.0',
    })),
    { key: 'absence_details', header: 'Détail des absences', width: 42, wrap: true },
    { key: 'overtime_25', header: 'H. sup. 25 %', width: 10, num: '0.00' },
    { key: 'overtime_50', header: 'H. sup. 50 %', width: 10, num: '0.00' },
    { key: 'bonus_amount', header: 'Primes (€)', width: 11, num: '#,##0.00 €' },
    { key: 'bonus_label', header: 'Motif prime', width: 20, wrap: true },
    { key: 'travel_days', header: 'Grands dépl. (j)', width: 10, num: '0' },
    { key: 'trip_count', header: 'Indemn. trajet (nb)', width: 10, num: '0' },
    { key: 'advance', header: 'Acompte (€)', width: 11, num: '#,##0.00 €' },
    { key: 'comment', header: 'Observations', width: 30, wrap: true },
  ];
  ws.columns = columns.map((c) => ({ key: c.key, width: c.width }));
  const lastCol = columns.length;

  const RED = 'FFD71920';
  const YELLOW = 'FFFFD400';
  const BLACK = 'FF111111';

  ws.mergeCells(1, 4, 1, lastCol);
  const title = ws.getCell(1, 4);
  title.value = `AEROCLIM – Éléments variables de paie – ${data.label}`;
  title.font = { bold: true, size: 16, color: { argb: YELLOW } };
  title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: RED } };
  title.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 28;
  ws.getRow(2).height = 18;
  ws.getRow(3).height = 16;
  if (fs.existsSync(LOGO_FILE)) {
    const logoId = wb.addImage({ filename: LOGO_FILE, extension: 'png' });
    ws.addImage(logoId, { tl: { col: 0.1, row: 0.1 }, ext: { width: 215, height: 63 } });
  }

  ws.mergeCells(2, 4, 2, lastCol);
  ws.getCell(2, 4).value =
    `Période du ${data.from.split('-').reverse().join('/')} au ${data.to.split('-').reverse().join('/')} – ${data.workingDays} jours ouvrés` +
    (data.status === 'closed' ? ` – Saisie clôturée par ${data.closed_by}` : ' – Saisie non clôturée (provisoire)');
  ws.getCell(2, 4).font = { italic: true, color: { argb: data.status === 'closed' ? 'FF15803D' : RED } };
  ws.mergeCells(3, 4, 3, lastCol);
  ws.getCell(3, 4).value = `Exporté le ${new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}`;
  ws.getCell(3, 4).font = { size: 9, color: { argb: 'FF6B6B70' } };

  const header = ws.getRow(5);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: YELLOW } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLACK } };
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
    cell.border = { bottom: { style: 'medium', color: { argb: RED } } };
  });
  header.height = 46;

  let r = 6;
  for (const row of data.rows) {
    const values = { ...row.entry, last_name: row.user.last_name, first_name: row.user.first_name };
    const excelRow = ws.getRow(r);
    columns.forEach((c, i) => {
      const cell = excelRow.getCell(i + 1);
      const v = values[c.key];
      cell.value = c.num ? Number(v || 0) : v || '';
      if (c.num) {
        cell.numFmt = c.num;
        cell.alignment = { horizontal: 'center', vertical: 'top' };
      } else {
        cell.alignment = { wrapText: Boolean(c.wrap), vertical: 'top' };
      }
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFE4E4E7' } } };
      if (r % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F7F7' } };
    });
    excelRow.getCell(1).font = { bold: true };
    r++;
  }

  // Ligne des totaux
  const totalRow = ws.getRow(r);
  totalRow.getCell(1).value = 'TOTAL';
  columns.forEach((c, i) => {
    const cell = totalRow.getCell(i + 1);
    if (c.num && data.rows.length) {
      const letter = ws.getColumn(i + 1).letter;
      cell.value = { formula: `SUM(${letter}6:${letter}${r - 1})` };
      cell.numFmt = c.num;
      cell.alignment = { horizontal: 'center' };
    }
    cell.font = { bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: YELLOW } };
    cell.border = { top: { style: 'medium', color: { argb: BLACK } } };
  });

  return wb.xlsx.writeBuffer();
}

module.exports = { monthBounds, monthLabel, computeAbsences, defaultEntry, getMonth, saveEntries, sanitizeEntry, buildWorkbook, NUMERIC_FIELDS, ABSENCE_FIELDS };
