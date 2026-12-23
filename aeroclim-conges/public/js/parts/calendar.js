// Calendrier de choix d'une période : un premier clic pose le début, un second la fin.

import { $, $$, html, mount } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../core/icons.js';
import { addDays, addMonths, capitalize, dateLong, lastDay, monthName, today, weekday } from '../core/format.js';
import { me, typeOf } from '../core/state.js';

const DAYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];

/** Jours fériés, absences déjà posées et nombre de collègues absents, par jour. */
const cache = new Map();
export const clearCalendarCache = () => cache.clear();
async function loadMonth(month) {
  if (!cache.has(month)) {
    cache.set(
      month,
      api.get(`/planning?from=${month}-01&to=${lastDay(month)}`).then((data) => {
        const info = {};
        const at = (d) => (info[d] ||= { away: 0 });
        for (const h of data.holidays) at(h.date).holiday = h.label;
        for (const e of data.events) {
          for (let d = e.start_date < `${month}-01` ? `${month}-01` : e.start_date; d <= e.end_date && d <= lastDay(month); d = addDays(d, 1)) {
            if (e.user_id === me().id) at(d).mine = e;
            else if (e.status === 'approved') at(d).away++;
          }
        }
        return info;
      })
    );
    cache.get(month).catch(() => cache.delete(month));
  }
  return cache.get(month);
}

/**
 * @param {HTMLElement} el
 * @param {{start?: string, end?: string, showMine?: boolean, onChange: (start: string, end: string) => void}} options
 */
export function createCalendar(el, { start = '', end = '', showMine = true, onChange }) {
  let month = (start || today()).slice(0, 7);
  let picking = false;
  let hover = '';
  let focusDate = start || today();
  const info = {};

  const inRange = (d) => {
    if (!start) return false;
    const to = picking && hover > start ? hover : end;
    return d >= start && d <= (to || start);
  };

  function describe(d, i) {
    const parts = [capitalize(dateLong(d))];
    if (i.holiday) parts.push(`férié : ${i.holiday}`);
    if (showMine && i.mine) parts.push(`déjà posé : ${typeOf(i.mine.type).label.toLowerCase()}`);
    if (i.away) parts.push(`${i.away} ${i.away > 1 ? 'collègues absents' : 'collègue absent'}`);
    return parts.join(', ');
  }

  function monthGrid(m) {
    const first = `${m}-01`;
    const blanks = (weekday(first) + 6) % 7;
    const days = Array.from({ length: Number(lastDay(m).slice(8)) }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`);
    return html`<div class="cal-month"><h4 aria-live="polite">${capitalize(monthName(m))}</h4>
      <div class="cal-grid"><div class="cal-week" aria-hidden="true">${DAYS.map((d) => html`<span>${d}</span>`)}</div>
      <div class="cal-days">${days.map((d, i) => {
        const inf = info[d] || { away: 0 };
        const w = weekday(d);
        const cls = [
          w === 0 && 'is-sunday', w === 6 && 'is-saturday', inf.holiday && 'is-holiday', d === today() && 'is-today', inRange(d) && 'in-range',
          d === start && 'is-start', d === (end || start) && 'is-end', showMine && inf.mine && 'is-mine',
        ].filter(Boolean).join(' ');
        return html`<button type="button" class="${cls}" data-date="${d}" ${i === 0 && html`style="grid-column-start:${blanks + 1}"`} tabindex="${d === focusDate ? 0 : -1}" aria-label="${describe(d, inf)}" title="${[inf.holiday, showMine && inf.mine && 'Déjà posé'].filter(Boolean).join(' · ')}" aria-pressed="${inRange(d)}">${Number(d.slice(8))}${inf.away > 0 && html`<i>${inf.away}</i>`}</button>`;
      })}</div></div></div>`;
  }

  function draw() {
    if (!focusDate.startsWith(month) && !focusDate.startsWith(addMonths(month, 1))) focusDate = `${month}-01`;
    mount(
      el,
      html`<div class="cal"><button type="button" class="btn-icon cal-prev" aria-label="Mois précédent">${icon('left')}</button>
        <div class="cal-months">${monthGrid(month)}${monthGrid(addMonths(month, 1))}</div>
        <button type="button" class="btn-icon cal-next" aria-label="Mois suivant">${icon('right')}</button></div>
        <p class="cal-legend"><span class="lg-holiday">jour férié</span>${showMine && html`<span class="lg-mine">déjà posé</span>`}<span class="lg-away"><i>3</i> collègues absents ce jour-là</span></p>`
    );
  }
  function repaint() {
    $$('[data-date]', el).forEach((b) => {
      const d = b.dataset.date;
      b.classList.toggle('in-range', inRange(d));
      b.classList.toggle('is-start', d === start);
      b.classList.toggle('is-end', d === (picking && hover > start ? hover : end || start));
      b.setAttribute('aria-pressed', inRange(d));
      b.tabIndex = d === focusDate ? 0 : -1;
    });
  }
  async function show(m) {
    month = m;
    draw();
    const wanted = [m, addMonths(m, 1)];
    try {
      const loaded = await Promise.all(wanted.map(loadMonth));
      loaded.forEach((i) => Object.assign(info, i));
      if (month === m) {
        const active = document.activeElement?.dataset?.date;
        draw();
        if (active) $(`[data-date="${active}"]`, el)?.focus();
      }
    } catch {
      /* le calendrier reste utilisable sans ces indications */
    }
  }

  function pick(d) {
    focusDate = d;
    if (!picking || d < start) {
      start = d;
      end = d;
      picking = true;
    } else {
      end = d;
      picking = false;
    }
    hover = '';
    repaint();
    onChange(start, end);
  }

  el.addEventListener('click', (e) => {
    if (e.target.closest('.cal-prev')) return show(addMonths(month, -1));
    if (e.target.closest('.cal-next')) return show(addMonths(month, 1));
    const b = e.target.closest('[data-date]');
    if (b) pick(b.dataset.date);
  });
  el.addEventListener('pointerover', (e) => {
    const d = e.target.closest('[data-date]')?.dataset.date;
    if (picking && d && e.pointerType === 'mouse') {
      hover = d;
      repaint();
    }
  });
  el.addEventListener('keydown', (e) => {
    const d = e.target.dataset?.date;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!d || !step) return;
    e.preventDefault();
    focusDate = addDays(d, step);
    const m = focusDate.slice(0, 7);
    if (m < month || m > addMonths(month, 1)) show(m < month ? m : addMonths(m, -1));
    if (picking) hover = focusDate;
    repaint();
    $(`[data-date="${focusDate}"]`, el)?.focus();
  });

  show(month);
  return {
    /** Met le calendrier en accord avec les champs de date. */
    set(s, f) {
      start = s;
      end = f || s;
      picking = false;
      hover = '';
      if (s) {
        focusDate = s;
        const m = s.slice(0, 7);
        if (m !== month && m !== addMonths(month, 1)) return show(m);
      }
      repaint();
    },
  };
}
