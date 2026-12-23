'use strict';

// Outils de dates (toutes les dates sont manipulées au format 'AAAA-MM-JJ', sans fuseau horaire).

function parseDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  const [y, m, d] = str.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, n) {
  const d = new Date(date.getTime());
  d.setUTCDate(d.getUTCDate() + n);
  return d;
}

// « Aujourd'hui » à l'heure de Paris, quel que soit le fuseau horaire du serveur (un VPS est en général en UTC).
const parisDate = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });

function todayStr(now = new Date()) {
  const parts = Object.fromEntries(parisDate.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Jour, à l'heure de Paris, d'une date enregistrée par la base (« 2027-03-01 23:30:00 », en temps universel). */
const parisDay = (stamp) => todayStr(new Date(`${stamp.replace(' ', 'T')}Z`));

// Dimanche de Pâques (algorithme de Meeus / Jones / Butcher)
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

const holidayCache = new Map();

// Jours fériés en France métropolitaine
function frenchHolidays(year) {
  if (holidayCache.has(year)) return holidayCache.get(year);
  const easter = easterSunday(year);
  const list = {
    [`${year}-01-01`]: "Jour de l'an",
    [formatDate(addDays(easter, 1))]: 'Lundi de Pâques',
    [`${year}-05-01`]: 'Fête du Travail',
    [`${year}-05-08`]: 'Victoire 1945',
    [formatDate(addDays(easter, 39))]: 'Ascension',
    [formatDate(addDays(easter, 50))]: 'Lundi de Pentecôte',
    [`${year}-07-14`]: 'Fête nationale',
    [`${year}-08-15`]: 'Assomption',
    [`${year}-11-01`]: 'Toussaint',
    [`${year}-11-11`]: 'Armistice 1918',
    [`${year}-12-25`]: 'Noël',
  };
  holidayCache.set(year, list);
  return list;
}

function isHoliday(dateStr) {
  const year = Number(dateStr.slice(0, 4));
  return Boolean(frenchHolidays(year)[dateStr]);
}

// Jour ouvré (lundi → vendredi) ou, avec { saturday: true }, jour ouvrable (lundi → samedi), hors jours fériés.
function isWorkingDay(date, { saturday = false } = {}) {
  const dow = date.getUTCDay();
  if (dow === 0 || (dow === 6 && !saturday)) return false;
  return !isHoliday(formatDate(date));
}

/**
 * Nombre de jours décomptés pour une absence : ouvrés (lundi → vendredi), ou ouvrables (lundi → samedi)
 * avec { saturday: true }. Les jours fériés ne comptent jamais.
 * startPeriod : 'full' (journée entière) | 'pm' (début l'après-midi)
 * endPeriod   : 'full' (journée entière) | 'am' (fin le midi)
 */
function countWorkingDays(startStr, endStr, startPeriod = 'full', endPeriod = 'full', opts = {}) {
  const start = parseDate(startStr);
  const end = parseDate(endStr);
  if (!start || !end || end < start) return 0;
  let total = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (!isWorkingDay(d, opts)) continue;
    const ds = formatDate(d);
    let value = 1;
    if (ds === startStr && startPeriod === 'pm') value -= 0.5;
    if (ds === endStr && endPeriod === 'am') value -= 0.5;
    if (startStr === endStr && startPeriod === 'pm' && endPeriod === 'am') value = 0;
    total += Math.max(0, value);
  }
  return total;
}

module.exports = {
  parseDate,
  formatDate,
  addDays,
  todayStr,
  parisDay,
  easterSunday,
  frenchHolidays,
  isHoliday,
  isWorkingDay,
  countWorkingDays,
};
