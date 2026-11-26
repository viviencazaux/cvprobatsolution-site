'use strict';

const { parseDate, formatDate, todayStr, cpPeriodStartYear } = require('./calendar');

// Types d'absence. "counter" indique le compteur débité (null = pas de solde).
const LEAVE_TYPES = [
  { code: 'cp', label: 'Congés payés', counter: 'cp', color: '#d71920' },
  { code: 'rtt', label: 'RTT', counter: 'rtt', color: '#f5b800' },
  { code: 'maladie', label: 'Arrêt maladie', counter: null, color: '#6b7280' },
  { code: 'familial', label: 'Événement familial', counter: null, color: '#7c3aed' },
  { code: 'sans_solde', label: 'Congé sans solde', counter: null, color: '#0e7490' },
  { code: 'autre', label: 'Absence exceptionnelle', counter: null, color: '#1f2937' },
];
const LEAVE_TYPE_MAP = Object.fromEntries(LEAVE_TYPES.map((t) => [t.code, t]));

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Nombre de mois acquis sur la période de référence [1er juin N ; 31 mai N+1],
 * en comptant les mois terminés au plus tard à la date "upTo".
 * Un mois est compté si le salarié était présent au plus tard le 15 du mois.
 */
function monthsAcquired(periodStartYear, hireDate, upTo) {
  let months = 0;
  for (let i = 0; i < 12; i++) {
    const year = periodStartYear + Math.floor((5 + i) / 12);
    const month = (5 + i) % 12; // 0-indexé (5 = juin)
    const monthEnd = formatDate(new Date(Date.UTC(year, month + 1, 0)));
    if (upTo && monthEnd > upTo) break;
    if (hireDate) {
      const cutoff = formatDate(new Date(Date.UTC(year, month, 15)));
      if (hireDate > cutoff) continue;
    }
    months++;
  }
  return months;
}

function cpAcquired(user, periodStartYear, upTo) {
  const months = monthsAcquired(periodStartYear, user.hire_date, upTo);
  return round2(Math.min(user.cp_days_per_year, (months * user.cp_days_per_year) / 12));
}

function sumAdjustments(db, userId, counter, period) {
  const row = db
    .prepare('SELECT COALESCE(SUM(days), 0) AS total FROM balance_adjustments WHERE user_id = ? AND counter = ? AND period = ?')
    .get(userId, counter, period);
  return row.total;
}

function sumRequests(db, userId, type, from, to, statuses) {
  const placeholders = statuses.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(days), 0) AS total FROM leave_requests
       WHERE user_id = ? AND type = ? AND start_date >= ? AND start_date <= ? AND status IN (${placeholders})`
    )
    .get(userId, type, from, to, ...statuses);
  return row.total;
}

/**
 * Solde CP pour l'année de prise L (du 1er juin L au 31 mai L+1).
 * Les jours pris pendant cette année sont débités des droits acquis sur la période L-1.
 * Si la période d'acquisition n'est pas terminée, on affiche l'acquis à date et l'acquis prévisionnel.
 */
function cpBalanceForLeaveYear(db, user, leaveYear, today = todayStr()) {
  const acquisitionPeriod = leaveYear - 1;
  const acquiredToDate = cpAcquired(user, acquisitionPeriod, today);
  const acquiredFull = cpAcquired(user, acquisitionPeriod, null);
  const adjustments = sumAdjustments(db, user.id, 'cp', acquisitionPeriod);
  const from = `${leaveYear}-06-01`;
  const to = `${leaveYear + 1}-05-31`;
  const taken = sumRequests(db, user.id, 'cp', from, to, ['approved']);
  const pending = sumRequests(db, user.id, 'cp', from, to, ['pending']);
  return {
    leaveYear,
    label: `Du 01/06/${leaveYear} au 31/05/${leaveYear + 1}`,
    acquisitionLabel: `Acquis du 01/06/${acquisitionPeriod} au 31/05/${leaveYear}`,
    acquisitionComplete: acquiredToDate === acquiredFull && today > `${leaveYear}-05-31`,
    acquired: acquiredToDate,
    acquiredProjected: acquiredFull,
    adjustments: round2(adjustments),
    taken: round2(taken),
    pending: round2(pending),
    remaining: round2(acquiredToDate + adjustments - taken),
    remainingProjected: round2(acquiredFull + adjustments - taken),
  };
}

function rttBalanceForYear(db, user, year) {
  const adjustments = sumAdjustments(db, user.id, 'rtt', year);
  const taken = sumRequests(db, user.id, 'rtt', `${year}-01-01`, `${year}-12-31`, ['approved']);
  const pending = sumRequests(db, user.id, 'rtt', `${year}-01-01`, `${year}-12-31`, ['pending']);
  const acquired = user.rtt_days_per_year;
  return {
    year,
    label: `Année ${year}`,
    acquired: round2(acquired),
    adjustments: round2(adjustments),
    taken: round2(taken),
    pending: round2(pending),
    remaining: round2(acquired + adjustments - taken),
  };
}

/** Soldes affichés sur le tableau de bord. */
function computeBalances(db, user, today = todayStr()) {
  const currentLeaveYear = cpPeriodStartYear(today);
  const year = Number(today.slice(0, 4));
  return {
    cpCurrent: cpBalanceForLeaveYear(db, user, currentLeaveYear, today),
    cpNext: cpBalanceForLeaveYear(db, user, currentLeaveYear + 1, today),
    rtt: rttBalanceForYear(db, user, year),
  };
}

/**
 * Solde disponible pour une demande qui commence à "startDate".
 * Pour les CP, on utilise l'acquis prévisionnel (les droits seront acquis d'ici la prise).
 */
function availableForRequest(db, user, type, startDate, today = todayStr()) {
  const def = LEAVE_TYPE_MAP[type];
  if (!def || !def.counter) return null;
  if (!parseDate(startDate)) return null;
  if (def.counter === 'cp') {
    const b = cpBalanceForLeaveYear(db, user, cpPeriodStartYear(startDate), today);
    return { counter: 'cp', label: `CP ${b.label.toLowerCase()}`, available: round2(b.remainingProjected - b.pending) };
  }
  const b = rttBalanceForYear(db, user, Number(startDate.slice(0, 4)));
  return { counter: 'rtt', label: `RTT ${b.label.toLowerCase()}`, available: round2(b.remaining - b.pending) };
}

module.exports = {
  LEAVE_TYPES,
  LEAVE_TYPE_MAP,
  monthsAcquired,
  cpAcquired,
  cpBalanceForLeaveYear,
  rttBalanceForYear,
  computeBalances,
  availableForRequest,
};
