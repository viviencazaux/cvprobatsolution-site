'use strict';

// Types d'absence et compteurs de jours pris.
// Les droits à congés payés des salariés du BTP sont calculés et payés par la caisse CIBTP :
// l'application ne calcule pas de solde, elle compte seulement les jours posés.

const cal = require('./calendar');

const LEAVE_TYPES = [
  { code: 'cp', label: 'Congés payés', color: '#d71920' },
  { code: 'rtt', label: 'RTT', color: '#f5b800' },
  { code: 'maladie', label: 'Arrêt maladie', color: '#6b7280' },
  { code: 'familial', label: 'Événement familial', color: '#7c3aed' },
  { code: 'sans_solde', label: 'Congé sans solde', color: '#0e7490' },
  { code: 'autre', label: 'Absence exceptionnelle', color: '#1f2937' },
];
const LEAVE_TYPE_MAP = Object.fromEntries(LEAVE_TYPES.map((t) => [t.code, t]));

// Réglages par défaut : CP en jours ouvrables (règle de la caisse du BTP), RTT désactivés.
const DEFAULT_DISABLED = ['rtt'];

const round2 = (n) => Math.round(n * 100) / 100;

function getSetting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
}

function leaveSettings(db) {
  const mode = getSetting(db, 'cp_day_mode');
  const disabledRaw = getSetting(db, 'disabled_types');
  const disabled = disabledRaw === undefined ? DEFAULT_DISABLED : disabledRaw.split(',').filter(Boolean);
  return {
    cpDayMode: mode === 'ouvres' ? 'ouvres' : 'ouvrables',
    disabledTypes: disabled.filter((c) => c !== 'cp'),
    enabledTypes: LEAVE_TYPES.map((t) => t.code).filter((c) => c === 'cp' || !disabled.includes(c)),
  };
}

/** Unité de décompte d'un type d'absence : 'ouvrables' (lundi → samedi) ou 'ouvres' (lundi → vendredi). */
function unitFor(settings, type) {
  return type === 'cp' && settings.cpDayMode === 'ouvrables' ? 'ouvrables' : 'ouvres';
}

/** Nombre de jours décomptés pour une absence, selon son type et les réglages. */
function countDays(settings, type, start, end, startPeriod = 'full', endPeriod = 'full') {
  return cal.countWorkingDays(start, end, startPeriod, endPeriod, { saturday: unitFor(settings, type) === 'ouvrables' });
}

/**
 * Compteurs d'un salarié pour une année civile (absences dont le début est dans l'année).
 * taken : acceptées et commencées ; upcoming : acceptées à venir ; pending : en attente de validation.
 */
function computeCounters(db, user, year, today = cal.todayStr()) {
  const rows = db
    .prepare(
      `SELECT type, status, start_date, days FROM leave_requests
       WHERE user_id = ? AND status IN ('approved', 'pending') AND start_date >= ? AND start_date <= ?`
    )
    .all(user.id, `${year}-01-01`, `${year}-12-31`);
  const byType = {};
  for (const t of LEAVE_TYPES) byType[t.code] = { taken: 0, upcoming: 0, pending: 0 };
  for (const r of rows) {
    const c = byType[r.type] || (byType[r.type] = { taken: 0, upcoming: 0, pending: 0 });
    if (r.status === 'pending') c.pending += r.days;
    else if (r.start_date <= today) c.taken += r.days;
    else c.upcoming += r.days;
  }
  for (const c of Object.values(byType)) for (const k of Object.keys(c)) c[k] = round2(c[k]);
  return { year, byType };
}

module.exports = { LEAVE_TYPES, LEAVE_TYPE_MAP, DEFAULT_DISABLED, leaveSettings, unitFor, countDays, computeCounters };
