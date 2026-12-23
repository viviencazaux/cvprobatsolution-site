'use strict';

// Mise à jour d'une base de la version 1 : comptes, demandes, paie et réglages doivent être conservés.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const { openDatabase, SCHEMA_VERSION } = require('../src/db');
const { createApp } = require('../src/app');
const { createMailer } = require('../src/mail/mailer');
const { createMailQueue } = require('../src/mail/queue');
const { parseEmployees } = require('../src/employees-file');
const { seedIfEmpty, applyDefaultValidators } = require('../src/seed');

const TOKEN = 'a'.repeat(64);

function createV1Database(file) {
  const db = new DatabaseSync(file);
  db.exec(fs.readFileSync(path.join(__dirname, 'base-v1.sql'), 'utf8'));
  const hash = bcrypt.hashSync('Ancien1234', 6);
  const user = db.prepare('INSERT INTO users (username, first_name, last_name, email, role, password_hash, must_change_password) VALUES (?,?,?,?,?,?,?)');
  user.run('claire.durand', 'Claire', 'DURAND', 'claire@example.test', 'admin', hash, 0);
  user.run('hugo.morel', 'Hugo', 'MOREL', null, 'admin', hash, 0);
  user.run('alice.bernard', 'Alice', 'BERNARD', 'alice@example.test', 'employee', hash, 0);
  user.run('karim.petit', 'Karim', 'PETIT', null, 'employee', hash, 1);
  db.prepare('INSERT INTO sessions VALUES (?, 3, ?)').run(TOKEN, Date.now() + 3600_000);
  const req = db.prepare('INSERT INTO leave_requests (user_id, type, start_date, end_date, days, status, validator_id, backup_validator_id, comment) VALUES (?,?,?,?,?,?,?,?,?)');
  req.run(3, 'cp', '2026-08-03', '2026-08-07', 5, 'approved', 1, 2, 'Vacances');
  req.run(3, 'rtt', '2026-05-15', '2026-05-15', 1, 'approved', 1, 2, null);
  req.run(4, 'cp', '2027-02-08', '2027-02-12', 5, 'pending', 1, 2, null);
  db.exec("INSERT INTO balance_adjustments (user_id, counter, period, days, reason) VALUES (3, 'cp', 2026, -2, 'Correction')");
  db.exec("INSERT INTO payroll_months VALUES ('2026-11', 'closed', 1, '2026-12-01 08:00:00')");
  db.exec("INSERT INTO payroll_entries (month, user_id, meals, overtime_25, bonus_amount, bonus_label) VALUES ('2026-11', 3, 19, 4.5, 120, 'Astreinte')");
  const set = db.prepare('INSERT INTO settings VALUES (?, ?)');
  for (const [k, v] of Object.entries({ smtp_host: 'ssl0.ovh.net', smtp_port: '465', smtp_secure: 'true', smtp_user: 'conges.test@gmail.com', smtp_password: 'abcdefghijklmnop' })) set.run(k, v);
  db.exec("INSERT INTO audit_log (user_id, action, created_at) VALUES (3, 'login', '2026-12-20 07:30:00')");
  db.close();
}

test("une base de la version 1 est reprise sans rien perdre", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conges-v1-'));
  const file = path.join(dir, 'conges.db');
  createV1Database(file);

  const db = openDatabase(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(fs.existsSync(path.join(dir, 'sauvegardes', `avant-version-${SCHEMA_VERSION}.db`)), "copie de l'ancienne base");

  // La liste des salariés fournie avec la mise à jour ne recrée aucun compte
  const employees = parseEmployees('Nom;Prénom;E-mail;Rôle;Valideur\nDURAND;Claire;;Administrateur;1\nMOREL;Hugo;;Administrateur;2\nNOUVEAU;Compte;;;');
  assert.equal(seedIfEmpty(db, employees, dir, () => {}), null);
  applyDefaultValidators(db, employees);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 4);

  const mailer = createMailer({ env: {}, db, log: () => {} });
  assert.equal(mailer.publicSettings().host, 'smtp.gmail.com', 'réglage Gmail repris et corrigé');
  assert.ok(mailer.enabled);
  const queue = createMailQueue({ db, mailer });
  const server = await new Promise((resolve) => {
    const s = createApp({ db, mailer, queue, config: {} }).listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (p, cookie, options = {}) => {
    const r = await fetch(base + p, { ...options, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aeroclim', ...(cookie ? { Cookie: cookie } : {}) } });
    return { status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  try {
    // La session ouverte avant la mise à jour reste valable, et son jeton n'est plus lisible en base
    const cookieName = (await call('/login', '', { method: 'POST', body: JSON.stringify({ username: 'alice.bernard', password: 'Ancien1234' }) })).cookie.split('=')[0];
    const session = await call('/session', `${cookieName}=${TOKEN}`);
    assert.equal(session.data.user.username, 'alice.bernard');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token = ?').get(TOKEN).n, 0);

    // Les demandes, leur décompte et l'ancien RTT sont conservés
    const mine = (await call('/requests/mine', `${cookieName}=${TOKEN}`)).data;
    assert.deepEqual(mine.map((r) => [r.type, r.days, r.status]).sort(), [['cp', 5, 'approved'], ['rtt', 1, 'approved']]);

    // L'administratrice retrouve la paie, les valideurs et la demande en attente
    const admin = (await call('/login', '', { method: 'POST', body: JSON.stringify({ username: 'claire@example.test', password: 'Ancien1234' }) })).cookie;
    const payroll = (await call('/admin/payroll/2026-11', admin)).data;
    assert.equal(payroll.status, 'closed');
    const entry = payroll.rows.find((r) => r.user.id === 3).entry;
    assert.deepEqual([entry.meals, entry.overtime_25, entry.bonus_amount, entry.bonus_label], [19, 4.5, 120, 'Astreinte']);
    const settings = (await call('/admin/settings', admin)).data;
    assert.deepEqual([settings.defaultValidator, settings.defaultBackup], [1, 2]);
    assert.equal((await call('/admin/requests/pending', admin)).data.length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM balance_adjustments').get().n, 1, "l'historique des corrections reste en base");
  } finally {
    queue.stop();
    server.close();
    server.closeAllConnections();
    db.close();
  }

  // Un second démarrage ne refait pas la mise à jour
  const again = openDatabase(file);
  assert.equal(again.prepare('SELECT COUNT(*) AS n FROM users').get().n, 4);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
