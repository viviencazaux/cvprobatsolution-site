'use strict';

// Salariés, paramètres, saisie de paie, exports Excel, sauvegardes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { DatabaseSync } = require('node:sqlite');
const { startApp, linkToken } = require('./helpers');
const backup = require('../src/backup');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aeroclim-test-'));
async function openSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb.worksheets[0];
}
const findRow = (ws, text) => {
  let found = null;
  ws.eachRow((row) => {
    if (row.getCell(1).value === text) found = row;
  });
  return found;
};

test('salariés : adresse e-mail seule, création, adresse partagée, protections', async () => {
  const app = await startApp();
  try {
    const claire = await app.as('claire.durand');
    const id = app.id('karim.petit');
    assert.equal((await claire.put(`/admin/users/${id}`, { email: 'pas-une-adresse' })).status, 400);
    let r = await claire.put(`/admin/users/${id}`, { email: 'karim@example.test' });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.role, 'employee');
    assert.equal(r.data.user.active, true);
    assert.equal(r.data.warning, null);
    r = await claire.put(`/admin/users/${app.id('nina.roux')}`, { email: 'karim@example.test' });
    assert.match(r.data.warning, /aussi celle de Karim PETIT/);
    assert.equal((await claire.put(`/admin/users/${id}`, { email: '' })).data.user.email, null);

    r = await claire.post('/admin/users', { last_name: 'lefèvre', first_name: 'MARC OLIVIER' });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.username, 'marc-olivier.lefevre');
    assert.equal(r.data.user.last_name, 'LEFÈVRE');
    assert.match(r.data.temporaryPassword, /^Aero-\w{4}-\w{4}$/);
    assert.equal((await app.client().post('/login', { username: 'marc-olivier.lefevre', password: r.data.temporaryPassword })).status, 200);
    assert.equal((await claire.post('/admin/users', { last_name: 'Lefevre', first_name: 'Marc-Olivier' })).status, 409);

    const me = app.id('claire.durand');
    assert.equal((await claire.put(`/admin/users/${me}`, { role: 'employee' })).status, 400);
    assert.equal((await claire.put(`/admin/users/${me}`, { active: false })).status, 400);
    r = await claire.post(`/admin/users/${id}/reset-password`);
    assert.equal((await app.client().post('/login', { username: 'karim.petit', password: r.data.temporaryPassword })).status, 200);
  } finally {
    app.close();
  }
});

test('invitations : toutes les personnes jamais connectées qui ont une adresse', async () => {
  const app = await startApp({ config: { appUrl: 'https://conges.example.test' } });
  try {
    app.setEmail('karim.petit', 'karim@example.test');
    app.setEmail('nina.roux', 'nina@example.test');
    await app.as('nina.roux'); // s'est déjà connectée
    const claire = await app.as('claire.durand');
    let r = await claire.post('/admin/invite-all');
    assert.deepEqual(r.data.queued, ['Karim PETIT']);
    await app.queue.idle();
    assert.equal(app.mailer.sent[0].to, 'karim@example.test');
    assert.match(app.mailer.sent[0].text, /https:\/\/conges\.example\.test\/#\/mot-de-passe\?token=/);
    assert.equal((await app.client().post('/password/check', { token: linkToken(app.mailer.sent[0]) })).data.purpose, 'activate');
    assert.equal((await claire.post(`/admin/users/${app.id('paul.faure')}/invite`)).status, 400, 'pas d’adresse');
  } finally {
    app.close();
  }
});

test('paramètres : réservés aux administrateurs, modifiables un par un', async () => {
  const app = await startApp();
  try {
    const emp = await app.as('alice.bernard');
    for (const p of ['/admin/settings', '/admin/mail-settings', '/admin/status', '/admin/audit', '/admin/emails', '/admin/backup', '/admin/payroll/2027-03']) {
      assert.equal((await emp.get(p)).status, 403, p);
    }
    assert.equal((await app.client().get('/admin/users')).status, 401);
    const claire = await app.as('claire.durand');
    let r = await claire.put('/admin/settings', { defaultValidator: app.id('hugo.morel'), defaultBackup: app.id('claire.durand') });
    assert.equal(r.status, 200);
    r = await claire.put('/admin/settings', { appUrl: 'https://conges.example.test/' });
    assert.equal(r.data.appUrl, 'https://conges.example.test');
    assert.equal(r.data.defaultValidator, app.id('hugo.morel'), 'les autres réglages ne bougent pas');
    assert.equal((await claire.put('/admin/settings', { appUrl: 'conges.example.test' })).status, 400);
    assert.equal((await claire.put('/admin/settings', { defaultValidator: app.id('alice.bernard') })).status, 400);
    assert.equal((await claire.put('/admin/settings', { defaultBackup: app.id('hugo.morel') })).status, 400);
    r = await emp.get('/validators');
    assert.deepEqual([r.data.defaultPrimary, r.data.defaultBackup], [app.id('hugo.morel'), app.id('claire.durand')]);

    // CP en jours ouvrés et RTT réactivés
    r = await claire.put('/admin/settings', { cpDayMode: 'ouvres', disabledTypes: [] });
    assert.equal(r.data.cpDayMode, 'ouvres');
    r = await emp.post('/requests/preview', { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-06' });
    assert.equal(r.data.days, 5);
    assert.equal((await emp.post('/requests', { type: 'rtt', start_date: '2027-04-12', end_date: '2027-04-12' })).status, 201);
  } finally {
    app.close();
  }
});

test('saisie de paie : préremplissage, enregistrement ligne par ligne, clôture, Excel', async () => {
  const app = await startApp();
  try {
    const alice = await app.as('alice.bernard');
    const hugo = await app.as('hugo.morel');
    const claire = await app.as('claire.durand');
    const id = app.id('alice.bernard');
    // Congé à cheval sur deux mois : 26/02 → 03/03/2027 (vendredi et samedi en février, 3 jours en mars)
    let r = await alice.post('/requests', { type: 'cp', start_date: '2027-02-26', end_date: '2027-03-03' });
    await claire.post(`/admin/requests/${r.data.request.id}/decide`, { decision: 'approved' });

    r = await claire.get('/admin/payroll/2027-02');
    let row = r.data.rows.find((x) => x.user.id === id);
    assert.equal(row.entry.abs_cp, 2);
    assert.equal(row.entry.meals, 19, 'le samedi de congé ne retire pas de panier repas');
    r = await claire.get('/admin/payroll/2027-03');
    assert.equal(r.data.workingDays, 22); // 23 jours de semaine moins le lundi de Pâques
    assert.deepEqual(r.data.absenceColumns, ['cp', 'maladie', 'familial', 'sans_solde', 'autre'], 'pas de colonne RTT');
    row = r.data.rows.find((x) => x.user.id === id);
    assert.equal(row.saved, false);
    assert.equal(row.entry.abs_cp, 3);
    assert.equal(row.entry.meals, 19);
    assert.match(row.entry.absence_details, /Congés payés du 01\/03 au 03\/03 \(3 j ouvrables\)/);

    r = await claire.put('/admin/payroll/2027-03', { entries: [{ user_id: id, meals: 40 }] });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Alice BERNARD.*Paniers repas/);
    r = await claire.put('/admin/payroll/2027-03', { entries: [{ user_id: id, meals: 18, overtime_25: '4,5', bonus_amount: 150, bonus_label: 'Prime chantier' }] });
    assert.equal(r.data.entries[0].user_id, id);
    assert.equal(r.data.entries[0].abs_cp, 3, 'les valeurs proposées des autres cases sont gardées');
    r = await claire.get('/admin/payroll/2027-03');
    row = r.data.rows.find((x) => x.user.id === id);
    assert.equal(row.saved, true);
    assert.equal(row.entry.overtime_25, 4.5);
    assert.equal(r.data.rows.filter((x) => x.saved).length, 1, 'les autres lignes ne sont pas touchées');

    r = await claire.post('/admin/payroll/2027-03/close');
    assert.equal(r.data.status, 'closed');
    assert.ok(r.data.rows.every((x) => x.saved));
    assert.equal((await claire.put('/admin/payroll/2027-03', { entries: [] })).status, 409);
    assert.match((await hugo.get('/notifications')).data[0].message, /mars 2027 est clôturée par Claire DURAND/);
    assert.equal((await hugo.get('/home')).data.admin.payroll.status, 'draft');

    // Une absence acceptée après la clôture est signalée
    r = await claire.post('/admin/requests', { user_id: app.id('karim.petit'), type: 'maladie', start_date: '2027-03-15', end_date: '2027-03-16' });
    assert.match(r.data.warning, /mars 2027 est déjà clôturée/);

    r = await hugo.get('/admin/payroll/2027-03/export.xlsx');
    assert.equal(r.status, 200);
    const ws = await openSheet(r.buffer);
    assert.match(ws.getCell('D1').value, /mars 2027/);
    assert.equal(ws.getImages().length, 1, 'logo présent');
    const line = findRow(ws, 'BERNARD');
    assert.equal(line.getCell(3).value, 18);
    assert.equal(line.getCell(4).value, 3);
    const total = findRow(ws, 'TOTAL');
    assert.match(total.getCell(4).value.formula, /^SUM\(D6:D\d+\)$/);
    assert.equal(total.getCell(4).value.result, 3);

    assert.equal((await hugo.post('/admin/payroll/2027-03/reopen')).data.status, 'draft');
    assert.equal((await claire.get('/admin/payroll/2027-13')).status, 400);
  } finally {
    app.close();
  }
});

test('export Excel des absences de l’année', async () => {
  const app = await startApp();
  try {
    const alice = await app.as('alice.bernard');
    await alice.post('/requests', { type: 'cp', start_date: '2027-05-03', end_date: '2027-05-03', end_period: 'am', comment: '=1+1' });
    const claire = await app.as('claire.durand');
    const r = await claire.get('/admin/requests/export.xlsx?year=2027');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /absences-aeroclim-2027\.xlsx/);
    const line = findRow(await openSheet(r.buffer), 'BERNARD');
    assert.equal(line.getCell(3).value, 'Congés payés');
    assert.equal(line.getCell(5).value, '03/05/2027 matin');
    assert.equal(line.getCell(6).value, 0.5);
    assert.equal(line.getCell(7).value, 'En attente');
    assert.equal(line.getCell(9).value, '=1+1', 'un commentaire reste du texte, jamais une formule');
  } finally {
    app.close();
  }
});

test('sauvegardes : une par jour, et copie téléchargée sans les secrets', async () => {
  const dir = tempDir();
  const app = await startApp({ config: { dataDir: dir } });
  try {
    app.db.prepare("INSERT INTO settings (key, value) VALUES ('smtp_password', 'secret-de-test')").run();
    assert.ok(backup.dailyBackup(app.db, dir));
    assert.equal(backup.dailyBackup(app.db, dir), null, 'une seule par jour');
    for (let i = 1; i <= 35; i++) fs.writeFileSync(path.join(dir, 'sauvegardes', `conges-2020-01-${String((i % 31) + 1).padStart(2, '0')}.db`), 'x');
    fs.rmSync(path.join(dir, 'sauvegardes', backup.listBackups(dir).at(-1)));
    backup.dailyBackup(app.db, dir);
    assert.equal(backup.listBackups(dir).length, 30, 'les plus anciennes sont supprimées');

    fs.writeFileSync(path.join(dir, 'identifiants-initiaux.csv'), 'x');
    const claire = await app.as('claire.durand');
    let r = await claire.get('/admin/status');
    assert.equal(r.data.credentialsFile, true);
    assert.equal(r.data.users.active, 8);
    assert.equal(r.data.backups.count, 30);
    await claire.del('/admin/credentials-file');
    assert.equal((await claire.get('/admin/status')).data.credentialsFile, false);

    r = await claire.get('/admin/backup');
    assert.equal(r.status, 200);
    assert.ok(!r.buffer.includes('secret-de-test'), 'le mot de passe de la boîte d’envoi n’est pas dans la copie');
    const file = path.join(dir, 'copie.db');
    fs.writeFileSync(file, r.buffer);
    const copy = new DatabaseSync(file);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n, 8);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    copy.close();
    assert.ok(app.db.prepare("SELECT value FROM settings WHERE key = 'smtp_password'").get(), 'la base d’origine n’est pas modifiée');
    assert.ok((await claire.get('/admin/audit')).data.some((a) => a.action === 'backup_downloaded' && a.name === 'Claire DURAND'));
  } finally {
    app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
