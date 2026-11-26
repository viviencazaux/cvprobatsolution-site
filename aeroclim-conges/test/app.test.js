'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const cal = require('../src/calendar');
const bal = require('../src/balances');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { seedIfEmpty, makeUsername, EMPLOYEES } = require('../src/seed');

// ---------- Calendrier ----------
test('jours fériés 2026 (Pâques, Ascension, Pentecôte)', () => {
  const h = cal.frenchHolidays(2026);
  assert.equal(h['2026-04-06'], 'Lundi de Pâques');
  assert.equal(h['2026-05-14'], 'Ascension');
  assert.equal(h['2026-05-25'], 'Lundi de Pentecôte');
  assert.equal(Object.keys(h).length, 11);
});

test('décompte en jours ouvrés avec week-end, férié et demi-journées', () => {
  // Semaine du 11 au 15 mai 2026 : jeudi 14 = Ascension
  assert.equal(cal.countWorkingDays('2026-05-11', '2026-05-15'), 4);
  // Lundi → lundi suivant (8 jours calendaires, 6 ouvrés)
  assert.equal(cal.countWorkingDays('2026-03-02', '2026-03-09'), 6);
  assert.equal(cal.countWorkingDays('2026-03-02', '2026-03-02', 'pm'), 0.5);
  assert.equal(cal.countWorkingDays('2026-03-02', '2026-03-04', 'pm', 'am'), 2);
  assert.equal(cal.countWorkingDays('2026-03-07', '2026-03-08'), 0); // week-end
});

test('acquisition des CP : 25 jours sur 12 mois, prorata à l’embauche', () => {
  const user = { cp_days_per_year: 25, hire_date: null };
  assert.equal(bal.cpAcquired(user, 2025, null), 25);
  assert.equal(bal.cpAcquired(user, 2026, '2026-11-26'), 10.42); // juin → octobre = 5 mois
  assert.equal(bal.cpAcquired({ ...user, hire_date: '2025-09-20' }, 2025, null), 16.67); // octobre → mai = 8 mois
});

test('identifiants générés', () => {
  assert.equal(makeUsername('Marc Olivier', 'LORILLERE'), 'marc-olivier.lorillere');
  assert.equal(makeUsername('Evane', 'DE ALMEIDA'), 'evane.de-almeida');
  const names = EMPLOYEES.map(([l, f]) => makeUsername(f, l));
  assert.equal(new Set(names).size, names.length, 'identifiants uniques');
});

// ---------- API ----------
async function startServer() {
  const db = openDatabase(':memory:');
  const lines = seedIfEmpty(db, null, () => {});
  const sent = [];
  const app = createApp({ db, mailer: { send: async (...a) => sent.push(a) } });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const passwords = Object.fromEntries(lines.slice(1).map((l) => l.split(';')).map((c) => [c[2], c[3]]));
  return { db, server, base, passwords, sent };
}

function client(base) {
  let cookie = '';
  return async (path, { method = 'GET', body, csrf = true } = {}) => {
    const res = await fetch(base + '/api' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-Requested-With': 'aeroclim' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data };
  };
}

async function loginAndSetPassword(base, username, tmpPassword) {
  const c = client(base);
  let r = await c('/login', { method: 'POST', body: { username, password: tmpPassword } });
  assert.equal(r.status, 200);
  r = await c('/me/password', { method: 'POST', body: { current: tmpPassword, password: 'Nouveau123' } });
  assert.equal(r.status, 200);
  return c;
}

test('parcours complet : demande, validation, soldes, planning', async () => {
  const { db, server, base, passwords } = await startServer();
  try {
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 40);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin'").get().n, 2);

    // Connexion refusée avec un mauvais mot de passe
    const anon = client(base);
    let r = await anon('/login', { method: 'POST', body: { username: 'adrien.achard', password: 'faux' } });
    assert.equal(r.status, 401);
    // Protection CSRF
    r = await anon('/login', { method: 'POST', body: { username: 'adrien.achard', password: passwords['adrien.achard'] }, csrf: false });
    assert.equal(r.status, 403);

    // Le salarié doit changer son mot de passe avant tout
    const emp = client(base);
    await emp('/login', { method: 'POST', body: { username: 'adrien.achard', password: passwords['adrien.achard'] } });
    r = await emp('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05' } });
    assert.equal(r.status, 403);
    r = await emp('/me/password', { method: 'POST', body: { current: passwords['adrien.achard'], password: 'Nouveau123' } });
    assert.equal(r.status, 200);

    // Demande de CP
    r = await emp('/requests/preview', { method: 'POST', body: { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05' } });
    assert.equal(r.data.days, 5);
    r = await emp('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05', comment: 'Vacances' } });
    assert.equal(r.status, 201);
    const reqId = r.data.request.id;

    // Chevauchement refusé, mais demi-journées adjacentes acceptées
    r = await emp('/requests', { method: 'POST', body: { type: 'rtt', start_date: '2027-03-05', end_date: '2027-03-05' } });
    assert.equal(r.status, 409);

    // Les non-admins n'accèdent pas à l'administration
    r = await emp('/admin/users');
    assert.equal(r.status, 403);

    // Validation par Elodie (admin)
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    r = await elodie('/admin/requests?status=pending');
    assert.equal(r.data.length, 1);
    r = await elodie(`/admin/requests/${reqId}/decide`, { method: 'POST', body: { decision: 'refused' } });
    assert.equal(r.status, 400, 'un refus exige un motif');
    r = await elodie(`/admin/requests/${reqId}/decide`, { method: 'POST', body: { decision: 'approved' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.request.status, 'approved');

    // Notification reçue par le salarié
    r = await emp('/notifications');
    assert.match(r.data[0].message, /acceptée/);

    // Correction de solde
    const userId = db.prepare("SELECT id FROM users WHERE username='adrien.achard'").get().id;
    r = await elodie(`/admin/users/${userId}/adjustments`, { method: 'POST', body: { counter: 'rtt', period: 2027, days: 3, reason: 'Reprise' } });
    assert.equal(r.status, 201);

    // Planning : un collègue voit l'absence sans le motif
    const theo = await loginAndSetPassword(base, 'theo.doudoux', passwords['theo.doudoux']);
    r = await theo('/calendar?from=2027-03-01&to=2027-03-31');
    assert.equal(r.data.events.length, 1);
    assert.equal(r.data.events[0].type, 'absence');
    r = await elodie('/calendar?from=2027-03-01&to=2027-03-31');
    assert.equal(r.data.events[0].type, 'cp');

    // Un admin ne valide pas sa propre demande
    r = await elodie('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-04-05', end_date: '2027-04-06' } });
    r = await elodie(`/admin/requests/${r.data.request.id}/decide`, { method: 'POST', body: { decision: 'approved' } });
    assert.equal(r.status, 403);

    // Export CSV
    r = await elodie('/admin/export.csv?year=2027');
    assert.match(r.data, /ACHARD;Adrien;Congés payés;01\/03\/2027;05\/03\/2027;5;acceptée/);

    // Réinitialisation de mot de passe
    r = await elodie(`/admin/users/${userId}/reset-password`, { method: 'POST' });
    assert.match(r.data.temporaryPassword, /^Aero-/);
    assert.ok(bcrypt.compareSync(r.data.temporaryPassword, db.prepare('SELECT password_hash h FROM users WHERE id=?').get(userId).h));
  } finally {
    server.close();
  }
});
