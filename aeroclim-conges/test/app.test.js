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

test('décompte des CP en jours ouvrables (règle BTP) et des autres absences en jours ouvrés', () => {
  const ouvrables = { cpDayMode: 'ouvrables', enabledTypes: ['cp'] };
  const ouvres = { cpDayMode: 'ouvres', enabledTypes: ['cp'] };
  // Une semaine complète du lundi au dimanche : 6 jours ouvrables, 5 jours ouvrés
  assert.equal(bal.countDays(ouvrables, 'cp', '2027-03-01', '2027-03-07'), 6);
  assert.equal(bal.countDays(ouvres, 'cp', '2027-03-01', '2027-03-07'), 5);
  assert.equal(bal.countDays(ouvrables, 'maladie', '2027-03-01', '2027-03-07'), 5);
  // Deux semaines du lundi au samedi : 12 jours ouvrables
  assert.equal(bal.countDays(ouvrables, 'cp', '2027-03-01', '2027-03-13'), 12);
  // Samedi seul : 1 jour ouvrable ; jour férié (14 juillet 2027, mercredi) exclu
  assert.equal(bal.countDays(ouvrables, 'cp', '2027-03-06', '2027-03-06'), 1);
  assert.equal(bal.countDays(ouvrables, 'cp', '2027-07-12', '2027-07-17'), 5);
});

test('réglages par défaut : CP en jours ouvrables, RTT désactivés', () => {
  const db = openDatabase(':memory:');
  const st = bal.leaveSettings(db);
  assert.equal(st.cpDayMode, 'ouvrables');
  assert.ok(!st.enabledTypes.includes('rtt'));
  assert.ok(st.enabledTypes.includes('cp') && st.enabledTypes.includes('maladie'));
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
    r = await emp('/requests', { method: 'POST', body: { type: 'maladie', start_date: '2027-03-05', end_date: '2027-03-05' } });
    assert.equal(r.status, 409);
    // RTT désactivés par défaut (entreprise du BTP sans accord RTT)
    r = await emp('/requests', { method: 'POST', body: { type: 'rtt', start_date: '2027-04-05', end_date: '2027-04-05' } });
    assert.equal(r.status, 400);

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

    // Compteurs : uniquement les jours posés (pas de calcul de droits)
    const userId = db.prepare("SELECT id FROM users WHERE username='adrien.achard'").get().id;
    r = await emp('/me?year=2027');
    assert.deepEqual(r.data.counters.byType.cp, { taken: 0, upcoming: 5, pending: 0 });
    assert.equal(r.data.balances, undefined);
    r = await elodie('/admin/users?year=2027');
    assert.equal(r.data.find((u) => u.id === userId).counters.byType.cp.upcoming, 5);
    // Les corrections de solde n'existent plus
    r = await elodie(`/admin/users/${userId}/adjustments`, { method: 'POST', body: { counter: 'cp', period: 2027, days: 3, reason: 'x' } });
    assert.equal(r.status, 404);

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

// ---------- Saisie de paie ----------
test('saisie de paie : préremplissage, enregistrement, clôture, export Excel', async () => {
  const ExcelJS = require('exceljs');
  const { db, server, base, passwords } = await startServer();
  try {
    const emp = await loginAndSetPassword(base, 'julia.pilot', passwords['julia.pilot']);
    const marco = await loginAndSetPassword(base, 'marco.morera', passwords['marco.morera']);
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    const juliaId = db.prepare("SELECT id FROM users WHERE username='julia.pilot'").get().id;

    // Congé à cheval sur deux mois : 26/02/2027 → 03/03/2027 (2 j en février, 3 j en mars)
    let r = await emp('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-02-26', end_date: '2027-03-03' } });
    await elodie(`/admin/requests/${r.data.request.id}/decide`, { method: 'POST', body: { decision: 'approved' } });

    // Réservé aux administrateurs
    r = await emp('/admin/payroll/2027-03');
    assert.equal(r.status, 403);

    r = await elodie('/admin/payroll/2027-03');
    assert.equal(r.status, 200);
    assert.equal(r.data.workingDays, 22); // 23 jours de semaine moins le lundi de Pâques (29/03/2027)
    let julia = r.data.rows.find((x) => x.user.id === juliaId);
    assert.equal(julia.saved, false);
    assert.equal(julia.entry.abs_cp, 3);
    assert.equal(julia.entry.meals, 19);
    assert.match(julia.entry.absence_details, /Congés payés du 01\/03 au 03\/03 \(3 j ouvrables\)/);

    // Valeur invalide refusée
    r = await elodie('/admin/payroll/2027-03', { method: 'PUT', body: { entries: [{ user_id: juliaId, meals: -2 }] } });
    assert.equal(r.status, 400);

    // Enregistrement
    r = await elodie('/admin/payroll/2027-03', {
      method: 'PUT',
      body: { entries: [{ ...julia.entry, user_id: juliaId, meals: 18, overtime_25: 4.5, bonus_amount: 150, bonus_label: 'Prime chantier', advance: 200 }] },
    });
    assert.equal(r.status, 200);
    julia = r.data.rows.find((x) => x.user.id === juliaId);
    assert.equal(julia.saved, true);
    assert.equal(julia.entry.meals, 18);

    // Clôture : figée, Marco est notifié
    r = await elodie('/admin/payroll/2027-03/close', { method: 'POST' });
    assert.equal(r.data.status, 'closed');
    assert.ok(r.data.rows.every((x) => x.saved));
    r = await elodie('/admin/payroll/2027-03', { method: 'PUT', body: { entries: [] } });
    assert.equal(r.status, 409);
    r = await marco('/notifications');
    assert.match(r.data[0].message, /clôturée par Elodie CORDONNIER/);

    // Export Excel téléchargé par Marco
    const cookieRes = await fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aeroclim' },
      body: JSON.stringify({ username: 'marco.morera', password: 'Nouveau123' }),
    });
    const cookie = cookieRes.headers.get('set-cookie').split(';')[0];
    const res = await fetch(base + '/api/admin/payroll/2027-03/export.xlsx', { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
    const ws = wb.worksheets[0];
    assert.match(ws.getCell('D1').value, /mars 2027/);
    assert.equal(ws.getImages().length, 1, 'logo présent');
    let found = false;
    ws.eachRow((row) => {
      if (row.getCell(1).value === 'PILOT') {
        found = true;
        assert.equal(row.getCell(3).value, 18); // repas
        assert.equal(row.getCell(4).value, 3); // CP
      }
    });
    assert.ok(found);

    // Réouverture
    r = await elodie('/admin/payroll/2027-03/reopen', { method: 'POST' });
    assert.equal(r.data.status, 'draft');
  } finally {
    server.close();
  }
});

// ---------- Valideurs et notifications ----------
test('choix des valideurs : notifications et e-mails à Elodie, Marco et au salarié', async () => {
  const { db, server, base, passwords, sent } = await startServer();
  try {
    db.prepare("UPDATE users SET email = 'elodie@example.test' WHERE username = 'elodie.cordonnier'").run();
    db.prepare("UPDATE users SET email = 'marco@example.test' WHERE username = 'marco.morera'").run();
    db.prepare("UPDATE users SET email = 'tiago@example.test' WHERE username = 'tiago.borges'").run();
    const id = (u) => db.prepare('SELECT id FROM users WHERE username = ?').get(u).id;

    const emp = await loginAndSetPassword(base, 'tiago.borges', passwords['tiago.borges']);
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    const marco = await loginAndSetPassword(base, 'marco.morera', passwords['marco.morera']);

    // Par défaut : Elodie en priorité, Marco en second
    let r = await emp('/validators');
    assert.equal(r.data.defaultPrimary, id('elodie.cordonnier'));
    assert.equal(r.data.defaultBackup, id('marco.morera'));

    // Même valideur deux fois : refusé
    r = await emp('/requests', {
      method: 'POST',
      body: { type: 'cp', start_date: '2027-04-12', end_date: '2027-04-16', validator_id: id('elodie.cordonnier'), backup_validator_id: id('elodie.cordonnier') },
    });
    assert.equal(r.status, 400);
    // Un salarié ne peut pas être choisi comme valideur
    r = await emp('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-04-12', end_date: '2027-04-16', validator_id: id('adrien.achard') } });
    assert.equal(r.status, 400);

    sent.length = 0;
    r = await emp('/requests', {
      method: 'POST',
      body: { type: 'cp', start_date: '2027-04-12', end_date: '2027-04-16', validator_id: id('elodie.cordonnier'), backup_validator_id: id('marco.morera') },
    });
    assert.equal(r.status, 201);
    const reqId = r.data.request.id;
    assert.equal(r.data.request.validator_id, id('elodie.cordonnier'));

    // Notifications dans l'application
    assert.match((await elodie('/notifications')).data[0].message, /à valider en priorité/);
    assert.match((await marco('/notifications')).data[0].message, /second valideur/);
    assert.match((await emp('/notifications')).data[0].message, /bien été envoyée.*Elodie CORDONNIER.*Marco MORERA/);
    // E-mails aux adresses enregistrées
    const to = sent.map((m) => m[0]).sort();
    assert.deepEqual(to, ['elodie@example.test', 'marco@example.test', 'tiago@example.test']);

    // Validation par Marco (second valideur) : le salarié et Elodie sont prévenus
    sent.length = 0;
    r = await marco(`/admin/requests/${reqId}/decide`, { method: 'POST', body: { decision: 'approved' } });
    assert.equal(r.status, 200);
    assert.match((await emp('/notifications')).data[0].message, /acceptée par Marco MORERA/);
    assert.match((await elodie('/notifications')).data[0].message, /acceptée par Marco MORERA/);
    assert.deepEqual(sent.map((m) => m[0]).sort(), ['elodie@example.test', 'tiago@example.test']);

    // Mes demandes : noms des valideurs
    r = await emp('/requests/mine');
    assert.equal(r.data[0].validator_name, 'Elodie CORDONNIER');
    assert.equal(r.data[0].backup_validator_name, 'Marco MORERA');
  } finally {
    server.close();
  }
});

test('migration : une ancienne base reçoit les colonnes des valideurs', () => {
  const { DatabaseSync } = require('node:sqlite');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aeroclim-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY); CREATE TABLE leave_requests (id INTEGER PRIMARY KEY, user_id INTEGER, type TEXT,
    start_date TEXT, start_period TEXT, end_date TEXT, end_period TEXT, days REAL, comment TEXT, status TEXT, admin_comment TEXT,
    decided_by INTEGER, decided_at TEXT, created_at TEXT)`);
  old.close();
  const db = openDatabase(file);
  const cols = db.prepare('PRAGMA table_info(leave_requests)').all().map((c) => c.name);
  assert.ok(cols.includes('validator_id') && cols.includes('backup_validator_id'));
  db.close();
});

test('saisie de l’adresse e-mail d’un salarié par un administrateur', async () => {
  const { db, server, base, passwords } = await startServer();
  try {
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    const user = db.prepare("SELECT * FROM users WHERE username = 'brian.forest'").get();
    let r = await elodie(`/admin/users/${user.id}`, { method: 'PUT', body: { email: 'pas-une-adresse' } });
    assert.equal(r.status, 400);
    r = await elodie(`/admin/users/${user.id}`, { method: 'PUT', body: { email: 'brian@example.test' } });
    assert.equal(r.status, 200);
    const after = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    assert.equal(after.email, 'brian@example.test');
    // Les autres informations ne changent pas
    assert.equal(after.role, user.role);
    assert.equal(after.cp_days_per_year, user.cp_days_per_year);
    assert.equal(after.active, 1);
    r = await elodie('/admin/users');
    assert.equal(r.data.find((u) => u.id === user.id).email, 'brian@example.test');
    // Suppression de l'adresse
    r = await elodie(`/admin/users/${user.id}`, { method: 'PUT', body: { email: '' } });
    assert.equal(db.prepare('SELECT email FROM users WHERE id = ?').get(user.id).email, null);
  } finally {
    server.close();
  }
});

// ---------- Envoi réel d'e-mails (serveur SMTP local de test) ----------
function startFakeSmtp() {
  const net = require('node:net');
  const received = [];
  const server = net.createServer((sock) => {
    let data = false;
    let buf = '';
    let mail = { from: '', to: [], body: '' };
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) {
          if (line === '.') {
            data = false;
            received.push(mail);
            mail = { from: '', to: [], body: '' };
            sock.write('250 OK\r\n');
          } else mail.body += line + '\n';
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd === 'AUTH') sock.write(line.includes('PLAIN') ? '235 OK\r\n' : '334 VXNlcm5hbWU6\r\n');
        else if (cmd === 'MAIL') { mail.from = line; sock.write('250 OK\r\n'); }
        else if (cmd === 'RCPT') { mail.to.push(line); sock.write('250 OK\r\n'); }
        else if (cmd === 'DATA') { data = true; sock.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { sock.end('221 bye\r\n'); }
        else if (cmd === 'RSET' || cmd === 'NOOP') sock.write('250 OK\r\n');
        else sock.write('235 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, received })));
}

test('paramètres e-mail saisis dans l’application : envoi réel des notifications', async () => {
  const { createMailer } = require('../src/mailer');
  const smtp = await startFakeSmtp();
  const db = openDatabase(':memory:');
  const lines = seedIfEmpty(db, null, () => {});
  const passwords = Object.fromEntries(lines.slice(1).map((l) => l.split(';')).map((c) => [c[2], c[3]]));
  const mailer = createMailer({ env: {}, db, log: () => {} });
  const app = createApp({ db, mailer });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    let r = await elodie('/admin/mail-settings');
    assert.equal(r.data.enabled, false);
    r = await elodie('/admin/test-email', { method: 'POST', body: { to: 'x@example.test' } });
    assert.equal(r.status, 400);

    r = await elodie('/admin/mail-settings', {
      method: 'PUT',
      body: { host: '127.0.0.1', port: smtp.port, secure: false, user: 'conges@example.test', password: 'secret-de-test', from: '' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.enabled, true);
    assert.equal(r.data.settings.hasPassword, true);
    assert.equal(r.data.settings.password, undefined, 'le mot de passe n’est jamais renvoyé');

    r = await elodie('/admin/test-email', { method: 'POST', body: { to: 'destinataire@example.test' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(smtp.received.length, 1);
    assert.match(smtp.received[0].to[0], /destinataire@example\.test/);
    assert.match(smtp.received[0].from, /conges@example\.test/);

    // Une demande de congés envoie un e-mail au valideur et au salarié
    db.prepare("UPDATE users SET email = 'elodie@example.test' WHERE username = 'elodie.cordonnier'").run();
    db.prepare("UPDATE users SET email = 'enzo@example.test' WHERE username = 'enzo.garrigos'").run();
    const emp = await loginAndSetPassword(base, 'enzo.garrigos', passwords['enzo.garrigos']);
    r = await emp('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-05-03', end_date: '2027-05-04' } });
    assert.equal(r.status, 201);
    await new Promise((res) => setTimeout(res, 500));
    const recipients = smtp.received.slice(1).map((m) => m.to.join(',')).join(' ');
    assert.match(recipients, /elodie@example\.test/);
    assert.match(recipients, /enzo@example\.test/);

    // Mauvais serveur : message d'erreur compréhensible
    await elodie('/admin/mail-settings', { method: 'PUT', body: { host: '127.0.0.1', port: 1, secure: false, user: 'conges@example.test', password: '' } });
    r = await elodie('/admin/test-email', { method: 'POST', body: { to: 'destinataire@example.test' } });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Impossible de joindre le serveur/);
  } finally {
    server.close();
    smtp.server.close();
  }
});

test('onglet Paramètres : réservé aux admins, valideurs par défaut et lien dans les e-mails', async () => {
  const { db, server, base, passwords, sent } = await startServer();
  try {
    const id = (u) => db.prepare('SELECT id FROM users WHERE username = ?').get(u).id;
    const emp = await loginAndSetPassword(base, 'maud.taddei', passwords['maud.taddei']);
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);

    // Inaccessible aux salariés
    assert.equal((await emp('/admin/settings')).status, 403);
    assert.equal((await emp('/admin/mail-settings')).status, 403);
    assert.equal((await emp('/admin/mail-settings', { method: 'PUT', body: { host: 'x' } })).status, 403);

    let r = await elodie('/admin/settings');
    assert.equal(r.data.defaultValidator, id('elodie.cordonnier'));

    // Inverser l'ordre : Marco en priorité, Elodie en second
    r = await elodie('/admin/settings', {
      method: 'PUT',
      body: { defaultValidator: id('marco.morera'), defaultBackup: id('elodie.cordonnier'), appUrl: 'https://conges.example.test/' },
    });
    assert.equal(r.status, 200);
    r = await emp('/validators');
    assert.equal(r.data.defaultPrimary, id('marco.morera'));
    assert.equal(r.data.defaultBackup, id('elodie.cordonnier'));

    // Un salarié ne peut pas être valideur par défaut
    r = await elodie('/admin/settings', { method: 'PUT', body: { defaultValidator: id('maud.taddei') } });
    assert.equal(r.status, 400);

    // Le lien de l'application figure dans les e-mails
    db.prepare("UPDATE users SET email = 'maud@example.test' WHERE username = 'maud.taddei'").run();
    sent.length = 0;
    await emp('/requests', { method: 'POST', body: { type: 'cp', start_date: '2027-06-07', end_date: '2027-06-08' } });
    const mail = sent.find((m) => m[0] === 'maud@example.test');
    assert.match(mail[2], /https:\/\/conges\.example\.test\/#\/mes-demandes/);
  } finally {
    server.close();
  }
});

// ---------- Mot de passe oublié / première connexion ----------
async function startServerWithMail(opts = {}) {
  const db = openDatabase(':memory:');
  const lines = seedIfEmpty(db, null, () => {});
  const passwords = Object.fromEntries(lines.slice(1).map((l) => l.split(';')).map((c) => [c[2], c[3]]));
  const sent = [];
  const mailer = { enabled: true, send: async (to, subject, text) => sent.push({ to, subject, text }) };
  const app = createApp({ db, mailer, ...opts });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return { db, server, base: `http://127.0.0.1:${server.address().port}`, passwords, sent };
}
const tokenFrom = (mail) => mail.text.match(/#\/mot-de-passe\?token=([\w-]+)/)[1];

test('première connexion : e-mail de confirmation puis création du mot de passe', async () => {
  const { db, server, base, sent } = await startServerWithMail();
  try {
    db.prepare("UPDATE users SET email = 'julien.desmaele@example.test' WHERE username = 'julien.desmaele'").run();
    const anon = client(base);

    // Adresse inconnue : même réponse, aucun e-mail
    let r = await anon('/password/request', { method: 'POST', body: { purpose: 'activate', login: 'inconnu@example.test' } });
    assert.equal(r.status, 200);
    assert.equal(sent.length, 0);
    // Un identifiant ne suffit pas pour la première connexion (adresse e-mail obligatoire)
    r = await anon('/password/request', { method: 'POST', body: { purpose: 'activate', login: 'julien.desmaele' } });
    assert.equal(r.status, 400);

    r = await anon('/password/request', { method: 'POST', body: { purpose: 'activate', login: 'Julien.Desmaele@Example.test' } });
    assert.equal(r.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'julien.desmaele@example.test');
    assert.match(sent[0].subject, /Créez votre mot de passe/);
    assert.match(sent[0].text, new RegExp(`${base.replace(/[.:/]/g, (c) => '\\' + c)}/#/mot-de-passe\\?token=`));
    const token = tokenFrom(sent[0]);
    // Le jeton n'est pas stocké en clair
    assert.equal(db.prepare('SELECT COUNT(*) n FROM password_tokens WHERE token_hash = ?').get(token).n, 0);

    r = await anon('/password/check', { method: 'POST', body: { token } });
    assert.equal(r.data.purpose, 'activate');
    assert.equal(r.data.username, 'julien.desmaele');

    // Mot de passe trop faible refusé
    r = await anon('/password/reset', { method: 'POST', body: { token, password: 'court' } });
    assert.equal(r.status, 400);
    r = await anon('/password/reset', { method: 'POST', body: { token, password: 'MonMotDePasse2027' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.must_change_password, false);
    // Connecté directement après
    assert.equal((await anon('/me')).status, 200);

    // Lien à usage unique
    r = await anon('/password/reset', { method: 'POST', body: { token, password: 'AutreMotDePasse9' } });
    assert.equal(r.status, 400);

    // Connexion avec l'adresse e-mail
    const c2 = client(base);
    r = await c2('/login', { method: 'POST', body: { username: 'julien.desmaele@example.test', password: 'MonMotDePasse2027' } });
    assert.equal(r.status, 200);
  } finally {
    server.close();
  }
});

test('mot de passe oublié : lien par e-mail, expiration et ancien mot de passe invalidé', async () => {
  const { db, server, base, passwords, sent } = await startServerWithMail();
  try {
    db.prepare("UPDATE users SET email = 'laurent@example.test' WHERE username = 'laurent.gilles'").run();
    const old = passwords['laurent.gilles'];
    const anon = client(base);
    // Par identifiant : l'e-mail part vers l'adresse enregistrée
    let r = await anon('/password/request', { method: 'POST', body: { purpose: 'reset', login: 'laurent.gilles' } });
    assert.equal(r.status, 200);
    assert.equal(sent[0].to, 'laurent@example.test');
    assert.match(sent[0].subject, /Réinitialisation/);
    const token = tokenFrom(sent[0]);

    // Lien expiré
    db.prepare('UPDATE password_tokens SET expires_at = ?').run(Date.now() - 1000);
    r = await anon('/password/check', { method: 'POST', body: { token } });
    assert.equal(r.status, 400);

    // Nouvelle demande, nouveau lien
    r = await anon('/password/request', { method: 'POST', body: { purpose: 'reset', login: 'laurent@example.test' } });
    const token2 = tokenFrom(sent[1]);
    r = await anon('/password/reset', { method: 'POST', body: { token: token2, password: 'NouveauSecret42' } });
    assert.equal(r.status, 200);
    const c2 = client(base);
    assert.equal((await c2('/login', { method: 'POST', body: { username: 'laurent.gilles', password: old } })).status, 401);
    assert.equal((await c2('/login', { method: 'POST', body: { username: 'laurent.gilles', password: 'NouveauSecret42' } })).status, 200);

    // Faux jeton
    assert.equal((await anon('/password/check', { method: 'POST', body: { token: 'nimportequoi' } })).status, 400);
  } finally {
    server.close();
  }
});

test('liens de mot de passe : en-tête Host falsifié refusé sans adresse configurée', async () => {
  const { db, server, base, sent } = await startServerWithMail();
  try {
    db.prepare("UPDATE users SET email = 'cyrielle@example.test' WHERE username = 'cyrielle.hoffmann'").run();
    const port = new URL(base).port;
    const http = require('node:http');
    const post = (host) =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({ purpose: 'reset', login: 'cyrielle@example.test' });
        const req = http.request(
          { host: '127.0.0.1', port, path: '/api/password/request', method: 'POST', headers: { Host: host, 'Content-Type': 'application/json', 'X-Requested-With': 'aeroclim', 'Content-Length': Buffer.byteLength(body) } },
          (res) => {
            let d = '';
            res.on('data', (c) => (d += c));
            res.on('end', () => resolve({ status: res.statusCode, body: d }));
          }
        );
        req.on('error', reject);
        req.end(body);
      });
    const r = await post('attaquant.example.com');
    assert.equal(r.status, 503);
    assert.equal(sent.length, 0);
  } finally {
    server.close();
  }
});

test('invitation des salariés par un administrateur', async () => {
  const { db, server, base, passwords, sent } = await startServerWithMail({ appUrl: 'https://conges.example.test' });
  try {
    db.prepare("UPDATE users SET email = 'a@example.test' WHERE username = 'jimmy.nabaes'").run();
    db.prepare("UPDATE users SET email = 'b@example.test' WHERE username = 'teddy.simper'").run();
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    const emp = await loginAndSetPassword(base, 'teddy.simper', passwords['teddy.simper']);
    assert.equal((await emp('/admin/invite-all', { method: 'POST' })).status, 403);
    sent.length = 0;
    const r = await elodie('/admin/invite-all', { method: 'POST' });
    assert.equal(r.status, 200);
    // Teddy s'est déjà connecté : seul Jimmy est invité
    assert.deepEqual(r.data.sent, ['Jimmy NABAES']);
    assert.equal(sent[0].to, 'a@example.test');
    assert.match(sent[0].text, /https:\/\/conges\.example\.test\/#\/mot-de-passe\?token=/);
    const nId = db.prepare("SELECT id FROM users WHERE username = 'brian.forest'").get().id;
    assert.equal((await elodie(`/admin/users/${nId}/invite`, { method: 'POST' })).status, 400); // pas d'adresse
  } finally {
    server.close();
  }
});

test('adresse Gmail : le serveur de Gmail est imposé même si un autre fournisseur est choisi', async () => {
  const { db, server, base, passwords } = await startServerWithMail();
  try {
    const { createMailer } = require('../src/mailer');
    server.close();
    const mailer = createMailer({ env: {}, db, log: () => {} });
    const app = createApp({ db, mailer });
    const srv = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const b = `http://127.0.0.1:${srv.address().port}`;
    try {
      const elodie = await loginAndSetPassword(b, 'elodie.cordonnier', passwords['elodie.cordonnier']);
      const r = await elodie('/admin/mail-settings', {
        method: 'PUT',
        body: { host: 'ssl0.ovh.net', port: 465, secure: true, user: 'aeroclim.conges@gmail.com', password: 'abcd efgh ijkl mnop' },
      });
      assert.equal(r.status, 200);
      assert.equal(r.data.settings.host, 'smtp.gmail.com');
      assert.equal(r.data.settings.port, 465);
      assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'smtp_password'").get().value, 'abcdefghijklmnop');
    } finally {
      srv.close();
    }
  } finally {
    server.close();
  }
});

test('paramètres : réactivation des RTT et passage des CP en jours ouvrés', async () => {
  const { server, base, passwords } = await startServer();
  try {
    const elodie = await loginAndSetPassword(base, 'elodie.cordonnier', passwords['elodie.cordonnier']);
    const emp = await loginAndSetPassword(base, 'bruno.salvado', passwords['bruno.salvado']);
    // Par défaut : une semaine du lundi au samedi = 6 jours ouvrables
    let r = await emp('/requests/preview', { method: 'POST', body: { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-06' } });
    assert.equal(r.data.days, 6);
    assert.equal(r.data.unit, 'ouvrables');
    r = await emp('/leave-types');
    assert.equal(r.data.find((t) => t.code === 'rtt').enabled, false);

    r = await elodie('/admin/settings', { method: 'PUT', body: { cpDayMode: 'ouvres', disabledTypes: [] } });
    assert.equal(r.status, 200);
    assert.equal(r.data.cpDayMode, 'ouvres');
    r = await emp('/requests/preview', { method: 'POST', body: { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-06' } });
    assert.equal(r.data.days, 5);
    r = await emp('/requests', { method: 'POST', body: { type: 'rtt', start_date: '2027-04-05', end_date: '2027-04-05' } });
    assert.equal(r.status, 201);
    // Un salarié ne peut pas modifier les réglages
    assert.equal((await emp('/admin/settings', { method: 'PUT', body: { cpDayMode: 'ouvrables' } })).status, 403);
  } finally {
    server.close();
  }
});
