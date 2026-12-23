// Nombres et dates en français. Les dates circulent au format AAAA-MM-JJ, sans fuseau horaire.

import { state } from './state.js';

const utc = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
const fmt = (options) => {
  const f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', ...options });
  // « 1 mars » s'écrit « 1er mars »
  return (s) => f.formatToParts(utc(s)).map((p) => (p.type === 'day' && p.value === '1' ? '1er' : p.value)).join('');
};

const dayMonth = fmt({ day: 'numeric', month: 'long' });
const dayMonthYear = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
const shortDayMonth = fmt({ day: 'numeric', month: 'short' });
export const dateLong = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const weekdayDate = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
export const monthName = (m) => fmt({ month: 'long', year: 'numeric' })(`${m}-15`);
export const weekdayShort = (s) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'short' }).format(utc(s)).replace('.', '');
export const dateShort = (s) => (s ? s.split('-').reverse().join('/') : '');
export { dayMonth, dayMonthYear, shortDayMonth };

export const today = () => state.session?.today || iso(new Date());
export const addDays = (s, n) => {
  const d = utc(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
export const addMonths = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
export const weekday = (s) => utc(s).getUTCDay();
export const lastDay = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

export const num = (n) => String(Math.round(Number(n || 0) * 100) / 100).replace('.', ',');
/** Accord : en français, le pluriel commence à 2 (« 1,5 jour »). */
export const plural = (n, one, many = `${one}s`) => (Math.abs(n) >= 2 ? many : one);
export const count = (n, one, many) => `${num(n)} ${plural(n, one, many)}`;
export const unitName = (unit, n = 2) => (unit === 'ouvrables' ? plural(n, 'ouvrable') : plural(n, 'ouvré'));

/** « du 1er au 5 mars 2027 », « du 26 février au 3 mars 2027 », « le 3 mai 2027 (matin) » */
export function period(r, { year = true } = {}) {
  const full = year ? dayMonthYear : dayMonth;
  if (r.start_date === r.end_date) {
    const half = r.start_period === 'pm' ? ' (après-midi)' : r.end_period === 'am' ? ' (matin)' : '';
    return `le ${full(r.start_date)}${half}`;
  }
  const from = r.start_period === 'pm' ? ' après-midi' : '';
  const to = r.end_period === 'am' ? ' matin' : '';
  const sameYear = r.start_date.slice(0, 4) === r.end_date.slice(0, 4);
  const sameMonth = r.start_date.slice(0, 7) === r.end_date.slice(0, 7);
  const start = sameMonth && !from && !to ? dayMonth(r.start_date).split(' ')[0] : sameYear ? dayMonth(r.start_date) : full(r.start_date);
  return `du ${start}${from} au ${full(r.end_date)}${to}`;
}

/** « aujourd'hui », « demain », « dans 12 jours », « il y a 3 jours » */
export function relativeDay(s) {
  const n = daysBetween(today(), s);
  if (n === 0) return "aujourd'hui";
  if (n === 1) return 'demain';
  if (n === -1) return 'hier';
  return n > 0 ? `dans ${n} jours` : `il y a ${-n} jours`;
}

/** Date et heure enregistrées par le serveur en temps universel. */
const stamp = (s) => new Date(`${s.replace(' ', 'T')}Z`);
export const dateTime = (s) => (s ? stamp(s).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
export const dateOfStamp = (s) => (s ? stamp(s).toLocaleDateString('fr-FR') : '');
export function ago(s) {
  const min = Math.round((Date.now() - stamp(s)) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 60 * 24) return `il y a ${Math.round(min / 60)} h`;
  return min < 60 * 24 * 7 ? `il y a ${count(Math.round(min / 1440), 'jour')}` : dateOfStamp(s);
}

/** Comparaison sans accents ni majuscules, pour les recherches. */
export const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
