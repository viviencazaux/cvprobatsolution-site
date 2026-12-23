'use strict';

// Types d'absence, réglages et compteurs de jours posés.
// Les droits à congés payés des salariés du BTP sont calculés et payés par la caisse CIBTP :
// l'application ne calcule pas de solde, elle compte seulement les jours posés.

const cal = require('./lib/calendar');

// Couleurs vérifiées pour rester distinctes en cas de daltonisme ; « ink » est la couleur de texte lisible dessus.
const LEAVE_TYPES = [
  { code: 'cp', label: 'Congés payés', short: 'CP', color: '#CD2B29', ink: '#FFFFFF' },
  { code: 'rtt', label: 'RTT', short: 'RTT', color: '#8A9BA6', ink: '#1E1D1B' },
  { code: 'maladie', label: 'Arrêt maladie', short: 'Maladie', color: '#D68800', ink: '#1E1D1B' },
  { code: 'familial', label: 'Événement familial', short: 'Familial', color: '#6A35A6', ink: '#FFFFFF' },
  { code: 'sans_solde', label: 'Congé sans solde', short: 'Sans solde', color: '#2E8FE0', ink: '#1E1D1B' },
  { code: 'autre', label: 'Absence exceptionnelle', short: 'Except.', color: '#2B8A62', ink: '#FFFFFF' },
];
const LEAVE_TYPE_MAP = Object.fromEntries(LEAVE_TYPES.map((t) => [t.code, t]));

// Réglages par défaut : CP en jours ouvrables (règle de la caisse du BTP), pas de RTT.
const DEFAULT_DISABLED = ['rtt'];

const round2 = (n) => Math.round(n * 100) / 100;

function readSetting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
}

function leaveSettings(db) {
  const mode = readSetting(db, 'cp_day_mode');
  const raw = readSetting(db, 'disabled_types');
  const disabled = raw === undefined || raw === null ? DEFAULT_DISABLED : raw.split(',').filter(Boolean);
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

/** Types d'absence avec leur état (proposé ou non) et leur unité de décompte. */
function describeTypes(db) {
  const st = leaveSettings(db);
  return LEAVE_TYPES.map((t) => ({ ...t, enabled: st.enabledTypes.includes(t.code), unit: unitFor(st, t.code) }));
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

module.exports = { LEAVE_TYPES, LEAVE_TYPE_MAP, DEFAULT_DISABLED, leaveSettings, unitFor, countDays, describeTypes, computeCounters };
