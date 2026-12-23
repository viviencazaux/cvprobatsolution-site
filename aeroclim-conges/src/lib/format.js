'use strict';

const { LEAVE_TYPE_MAP } = require('../leave-types');

const STATUS_LABELS = { pending: 'en attente', approved: 'acceptée', refused: 'refusée', cancelled: 'annulée' };

/** 2027-03-01 → 01/03/2027 */
const frDate = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');

/** 2.5 → « 2,5 » */
const frNumber = (n) => String(Math.round(Number(n || 0) * 100) / 100).replace('.', ',');

/** « 1 jour », « 2,5 jours » */
const frDays = (n) => `${frNumber(n)} jour${Math.abs(n) >= 2 ? 's' : ''}`;

/** « le 01/03/2027 (matin) », « du 01/03/2027 (après-midi) au 05/03/2027 » */
function describePeriod(r) {
  if (r.start_date === r.end_date) {
    const half = r.start_period === 'pm' ? ' (après-midi)' : r.end_period === 'am' ? ' (matin)' : '';
    return `le ${frDate(r.start_date)}${half}`;
  }
  const start = frDate(r.start_date) + (r.start_period === 'pm' ? ' (après-midi)' : '');
  const end = frDate(r.end_date) + (r.end_period === 'am' ? ' (matin)' : '');
  return `du ${start} au ${end}`;
}

const typeLabel = (code) => LEAVE_TYPE_MAP[code]?.label || code;

/** « Congés payés du 01/03/2027 au 05/03/2027 – 5 jours » */
function describeRequest(r) {
  return `${typeLabel(r.type)} ${describePeriod(r)} – ${frDays(r.days)}`;
}

module.exports = { STATUS_LABELS, frDate, frNumber, frDays, describePeriod, describeRequest, typeLabel };
