'use strict';

// Protections : comptes, liens de mot de passe, auto-validation, saisie de paie à plusieurs, boîte d'envoi.

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { startApp, createTestDb, fakeMailer, linkToken, lastNotification, PASSWORD } = require('./helpers');
const { createLimiter } = require('../src/lib/rate-limit');
const { createMailer } = require('../src/mail/mailer');
const { createMailQueue } = require('../src/mail/queue');
const passwords = require('../src/lib/passwords');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function withApp(options, fn) {
  const app = await startApp(options);
  try {
    await fn(app);
  } finally {
    app.close();
  }
}

test('une adresse e-mail démesurée est refusée tout de suite, sans bloquer l’application', () =>
  withApp({}, async (app) => {
    const alice = await app.as('alice.bernard');
    const claire = await app.as('claire.durand');
    const huge = `a@${'.'.repeat(300_000)}@`;
    const started = Date.now();
    assert.equal((await alice.patch('/me', { email: huge, password: PASSWORD })).status, 400);
    assert.equal((await claire.post('/admin/test-email', { to: huge })).status, 400);
    assert.equal((await claire.put(`/admin/users/${app.id('karim.petit')}`, { email: huge })).status, 400);
    assert.equal((await claire.put('/admin/mail-settings', { host: 'smtp.test', port: 465, secure: true, user: huge })).status, 400);
    assert.equal((await app.client().post('/password/request', { purpose: 'activate', login: huge })).status, 400);
    assert.ok(Date.now() - started < 1500, `réponse en ${Date.now() - started} ms`);
  }));

test('changer d’adresse demande le mot de passe, prévient l’ancienne adresse et ne prend pas celle d’un collègue', () =>
  withApp({ config: { appUrl: 'https://conges.example.test' } }, async (app) => {
    app.setEmail('alice.bernard', 'alice@example.test');
    app.setEmail('karim.petit', 'karim@example.test');
    const alice = await app.as('alice.bernard');
    assert.equal((await alice.patch('/me', { email: 'autre@example.test' })).status, 400, 'sans mot de passe');
    assert.equal((await alice.patch('/me', { email: 'autre@example.test', password: 'faux' })).status, 400);
    assert.equal((await alice.patch('/me', { email: 'Karim@example.test', password: PASSWORD })).status, 409);
    const r = await alice.patch('/me', { email: 'nouvelle@example.test', password: PASSWORD });
    assert.equal(r.data.user.email, 'nouvelle@example.test');
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => [m.to, m.subject]), [['alice@example.test', 'Votre adresse e-mail a changé – AEROCLIM Congés']]);
    assert.ok(!app.mailer.sent[0].text.includes('nouvelle@'), 'la nouvelle adresse n’est pas communiquée à l’ancienne');
    // Enregistrer la même adresse ne demande rien
    assert.equal((await alice.patch('/me', { email: 'nouvelle@example.test' })).status, 200);
  }));

test('le mot de passe actuel ne peut pas être cherché depuis une session ouverte', () =>
  withApp({}, async (app) => {
    const alice = await app.as('alice.bernard');
    for (let i = 0; i < 8; i++) assert.equal((await alice.post('/me/password', { current: `essai${i}`, password: 'UnAutre-Secret-9' })).status, 400);
    assert.equal((await alice.post('/me/password', { current: PASSWORD, password: 'UnAutre-Secret-9' })).status, 429);
  }));

test('mots de passe faciles à deviner refusés, conseil d’en changer pour les anciens', () =>
  withApp({}, async (app) => {
    const c = app.client();
    await c.post('/login', { username: 'alice.bernard', password: app.credentials['alice.bernard'] });
    for (const password of ['Aeroclim2027', 'AEROCLIM-77*', 'bernard.aeroclim1', 'Alice1234']) {
      const r = await c.post('/me/password', { password });
      assert.equal(r.status, 400, password);
      assert.match(r.data.error, /facile à deviner/);
    }
    // Un mot de passe choisi avant cette règle fonctionne toujours, mais on conseille d'en changer
    app.db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(passwords.hashSync('Aeroclim2027'), app.id('alice.bernard'));
    const r = await app.client().post('/login', { username: 'alice.bernard', password: 'Aeroclim2027' });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.weak_password, true);
    const alice = app.client();
    await alice.post('/login', { username: 'alice.bernard', password: 'Aeroclim2027' });
    await alice.post('/me/password', { current: 'Aeroclim2027', password: 'pinguin-bleu-7' });
    assert.equal((await alice.get('/session')).data.user.weak_password, false);
  }));

test('un lien de mot de passe ne sert plus après un changement d’adresse ou de mot de passe', () =>
  withApp({ config: { appUrl: 'https://conges.example.test' } }, async (app) => {
    const claire = await app.as('claire.durand');
    const invite = async (username) => {
      app.setEmail(username, 'mauvaise@example.test');
      app.mailer.sent.length = 0;
      assert.equal((await claire.post(`/admin/users/${app.id(username)}/invite`)).status, 200);
      await app.queue.idle();
      const token = linkToken(app.mailer.sent[0]);
      assert.equal((await app.client().post('/password/check', { token })).status, 200);
      return async (why) => assert.equal((await app.client().post('/password/reset', { token, password: 'Intrus-2027-x' })).status, 400, why);
    };
    let refused = await invite('karim.petit');
    await claire.put(`/admin/users/${app.id('karim.petit')}`, { email: 'karim@example.test' });
    await refused('adresse corrigée par l’administration');

    refused = await invite('nina.roux');
    const nina = app.client();
    await nina.post('/login', { username: 'nina.roux', password: app.credentials['nina.roux'] });
    assert.equal((await nina.post('/me/password', { password: PASSWORD })).status, 200);
    await refused('mot de passe choisi à la première connexion');

    refused = await invite('paul.faure');
    await claire.post(`/admin/users/${app.id('paul.faure')}/reset-password`);
    await refused('mot de passe provisoire créé par l’administration');

    refused = await invite('ana-maria.de-souza');
    await claire.put(`/admin/users/${app.id('ana-maria.de-souza')}`, { active: false });
    await claire.put(`/admin/users/${app.id('ana-maria.de-souza')}`, { active: true });
    await refused('compte désactivé puis réactivé');
  }));

test('un lien de mot de passe utilisé deux fois en même temps ne marche qu’une fois', () =>
  withApp({ config: { appUrl: 'https://conges.example.test' } }, async (app) => {
    app.setEmail('nina.roux', 'nina@example.test');
    await app.client().post('/password/request', { purpose: 'reset', login: 'nina.roux' });
    await app.queue.idle();
    const token = linkToken(app.mailer.sent[0]);
    const both = await Promise.all(['Premier-Secret-1', 'Second-Secret-2'].map((password) => app.client().post('/password/reset', { token, password })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  }));

test('refus de connexion : même durée que le compte existe ou non', () =>
  withApp({ config: { refusalMs: 400 } }, async (app) => {
    for (const username of ['alice.bernard', 'inconnu.total']) {
      const started = Date.now();
      assert.equal((await app.client().post('/login', { username, password: 'faux' })).status, 401);
      assert.ok(Date.now() - started >= 395, username);
    }
  }));

test('beaucoup de connexions en même temps : l’application répond toujours aux autres', () =>
  withApp({}, async (app) => {
    app.db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0').run(passwords.hashSync(PASSWORD));
    const names = app.db.prepare('SELECT username FROM users').all().map((u) => u.username);
    const logins = Promise.all([...names, ...names].map((username) => app.client().post('/login', { username, password: PASSWORD })));
    let worst = 0;
    let done = false;
    logins.then(() => (done = true));
    while (!done) {
      const started = Date.now();
      assert.equal((await fetch(`${app.base}/health`)).status, 200);
      worst = Math.max(worst, Date.now() - started);
      await wait(5);
    }
    assert.ok((await logins).every((r) => r.status === 200));
    assert.ok(worst < 1000, `attente la plus longue : ${worst} ms`);
  }));

test('toute l’entreprise derrière une même adresse Internet : personne n’est bloqué', () =>
  withApp({}, async (app) => {
    const c = app.client();
    for (let i = 0; i < 60; i++) assert.equal((await c.post('/password/request', { purpose: 'activate', login: `salarie${i}@example.test` })).status, 200);
    // La même adresse e-mail demandée en boucle, elle, est limitée
    for (let i = 0; i < 4; i++) await c.post('/password/request', { purpose: 'activate', login: 'insistant@example.test' });
    assert.equal((await c.post('/password/request', { purpose: 'activate', login: 'insistant@example.test' })).status, 429);
  }));

test('limiteur : les essais simultanés comptent, les réussites sont rendues', () => {
  const l = createLimiter({ max: 2, windowMs: 1000, message: 'stop' });
  l.take('a');
  l.take('a');
  assert.throws(() => l.take('a'), /stop/);
  l.giveBack('a');
  l.take('a');
  l.take('b');
  l.reset('a');
  l.take('a');
});

test('un administrateur ne peut ni valider ni annuler seul sa propre absence en passant par une saisie de groupe', () =>
  withApp({}, async (app) => {
    const claire = await app.as('claire.durand');
    const hugo = await app.as('hugo.morel');
    const me = app.id('claire.durand');
    const past = { type: 'cp', start_date: '2024-03-04', end_date: '2024-03-08' };
    // Un identifiant inexistant ne suffit pas à passer pour un groupe
    assert.equal((await claire.post('/admin/requests', { ...past, user_ids: [me, 999999] })).status, 403);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM leave_requests').get().n, 0);
    // Un collègue déjà absent non plus
    await claire.post('/admin/requests', { ...past, user_id: app.id('karim.petit') });
    let r = await claire.post('/admin/requests', { ...past, user_ids: [me, app.id('karim.petit')] });
    assert.equal(r.status, 201);
    assert.equal(r.data.created.length, 0);
    assert.equal(r.data.own.status, 'pending');
    assert.equal((await claire.post(`/admin/requests/${r.data.own.id}/decide`, { decision: 'approved' })).status, 403);
    // Une fois acceptée par l'autre administrateur et commencée, on ne l'annule plus soi-même
    assert.equal((await hugo.post(`/admin/requests/${r.data.own.id}/decide`, { decision: 'approved' })).status, 200);
    assert.equal((await claire.post(`/admin/batches/${r.data.batchId}/cancel`)).status, 400);
    r = await hugo.post(`/admin/batches/${r.data.batchId}/cancel`);
    assert.equal(r.data.cancelled, 1);
  }));

test('un ancien administrateur ne reçoit plus les demandes qui lui étaient adressées', () =>
  withApp({}, async (app) => {
    const alice = await app.as('alice.bernard');
    const claire = await app.as('claire.durand');
    const [zoe, hugo] = [app.id('zoe.abrial'), app.id('hugo.morel')];
    const r = await alice.post('/requests', { type: 'maladie', start_date: '2027-03-01', end_date: '2027-03-02', comment: 'Opération', validator_id: zoe });
    await claire.put(`/admin/users/${zoe}`, { role: 'employee' });
    app.db.exec('DELETE FROM notifications');
    await alice.post(`/requests/${r.data.request.id}/cancel`);
    assert.equal(lastNotification(app, 'zoe.abrial'), '');
    assert.match(lastNotification(app, 'claire.durand'), /a annulé sa demande/);
    // Plus aucun valideur désigné en poste : tous les administrateurs sont prévenus
    const q = await alice.post('/requests', { type: 'cp', start_date: '2027-04-05', end_date: '2027-04-09', validator_id: hugo, backup_validator_id: null });
    await claire.put(`/admin/users/${hugo}`, { active: false });
    app.db.exec('DELETE FROM notifications');
    await alice.post(`/requests/${q.data.request.id}/cancel`);
    assert.match(lastNotification(app, 'claire.durand'), /a annulé sa demande/);
  }));

test('un nouvel administrateur est annoncé aux autres, un changement d’adresse aussi', () =>
  withApp({}, async (app) => {
    app.setEmail('hugo.morel', 'hugo@example.test');
    const claire = await app.as('claire.durand');
    await claire.put(`/admin/users/${app.id('karim.petit')}`, { role: 'admin' });
    assert.match(lastNotification(app, 'hugo.morel'), /Claire DURAND a donné les droits d'administrateur à Karim PETIT/);
    assert.equal(lastNotification(app, 'claire.durand'), '');
    await app.queue.idle();
    app.mailer.sent.length = 0;
    await claire.put(`/admin/users/${app.id('hugo.morel')}`, { email: 'autre@example.test' });
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => m.to), ['hugo@example.test']);
  }));

test('une personne ne peut pas saturer la boîte d’envoi avec des demandes', () =>
  withApp({}, async (app) => {
    const alice = await app.as('alice.bernard');
    const dates = { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-02' };
    for (let i = 0; i < 30; i++) {
      const r = await alice.post('/requests', dates);
      assert.equal(r.status, 201);
      await alice.post(`/requests/${r.data.request.id}/cancel`);
    }
    assert.equal((await alice.post('/requests', dates)).status, 429);
  }));

test('paie : deux personnes saisissent en même temps sans rien effacer', () =>
  withApp({}, async (app) => {
    const claire = await app.as('claire.durand');
    const hugo = await app.as('hugo.morel');
    const id = app.id('karim.petit');
    await claire.put('/admin/payroll/2027-03', { entries: [{ user_id: id, bonus_amount: 350, bonus_label: 'Chantier' }] });
    const r = await hugo.put('/admin/payroll/2027-03', { entries: [{ user_id: id, overtime_25: 4 }] });
    assert.equal(r.data.entries[0].bonus_amount, 350, 'la réponse montre la saisie de l’autre personne');
    const row = (await claire.get('/admin/payroll/2027-03')).data.rows.find((x) => x.user.id === id);
    assert.deepEqual([row.entry.bonus_amount, row.entry.bonus_label, row.entry.overtime_25, row.entry.meals], [350, 'Chantier', 4, 22]);
  }));

test('paie : un mois clôturé ne change plus, et une annulation tardive est signalée', () =>
  withApp({}, async (app) => {
    const claire = await app.as('claire.durand');
    const alice = await app.as('alice.bernard');
    const r = await alice.post('/requests', { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-06' });
    await claire.post(`/admin/requests/${r.data.request.id}/decide`, { decision: 'approved' });
    const before = (await claire.post('/admin/payroll/2027-03/close')).data;
    assert.equal((await claire.post('/admin/payroll/2027-03/close')).status, 409);
    assert.equal(before.cpUnit, 'ouvrables');
    await claire.post('/admin/users', { last_name: 'Nouveau', first_name: 'Venu' });
    await claire.put('/admin/settings', { cpDayMode: 'ouvres' });
    let after = (await claire.get('/admin/payroll/2027-03')).data;
    assert.equal(after.rows.length, before.rows.length);
    assert.equal(after.cpUnit, 'ouvrables');
    assert.equal(after.rows.filter((x) => x.differs).length, 0, 'le changement de réglage ne crée pas d’écart');
    // Congé annulé après la clôture
    await alice.post(`/requests/${r.data.request.id}/cancel`);
    assert.match(lastNotification(app, 'claire.durand'), /La paie de mars 2027 est déjà clôturée : rouvrez le mois/);
    after = (await claire.get('/admin/payroll/2027-03')).data;
    assert.deepEqual(after.rows.filter((x) => x.differs).map((x) => x.user.last_name), ['BERNARD']);
    assert.equal((await claire.post('/admin/payroll/2027-03/reopen')).data.cpUnit, 'ouvres');
  }));

test('date de sortie : le salarié reste dans la paie jusqu’à son départ, puis son compte se ferme', () =>
  withApp({}, async (app) => {
    const { closeDepartedAccounts } = require('../src/departures');
    const claire = await app.as('claire.durand');
    const karim = await app.as('karim.petit');
    const id = app.id('karim.petit');
    const line = async (month) => (await claire.get(`/admin/payroll/${month}`)).data.rows.find((x) => x.user.id === id);
    assert.equal((await claire.put(`/admin/users/${id}`, { hire_date: '2027-06-01', departure_date: '2027-03-12' })).status, 400, 'sortie avant l’entrée');
    let r = await claire.put(`/admin/users/${id}`, { departure_date: '2027-03-12' });
    assert.equal(r.data.user.active, true, 'départ à venir : le compte reste ouvert');
    assert.equal((await line('2027-03')).entry.meals, 10, 'jusqu’au 12 mars');
    assert.equal((await line('2027-02')).entry.meals, 20);
    assert.equal(await line('2027-04'), undefined);
    // Un congé accepté qui dépasse la date de sortie ne compte que jusqu'à celle-ci
    await claire.post('/admin/requests', { user_id: id, type: 'cp', start_date: '2027-03-11', end_date: '2027-03-20' });
    assert.deepEqual([(await line('2027-03')).entry.abs_cp, (await line('2027-03')).entry.meals], [2, 8]);
    app.db.prepare('DELETE FROM leave_requests').run();
    assert.deepEqual(closeDepartedAccounts(app.db, '2027-03-12'), []);
    assert.deepEqual(closeDepartedAccounts(app.db, '2027-03-13').map((u) => u.username), ['karim.petit']);
    assert.equal((await karim.get('/me')).status, 401);
    assert.equal((await line('2027-03')).entry.meals, 10, 'toujours dans la paie de son dernier mois');

    // Compte désactivé sans date : sortie aujourd'hui ; réactivé : la date passée s'efface
    r = await claire.put(`/admin/users/${app.id('nina.roux')}`, { active: false });
    const today = (await claire.get('/session')).data.today;
    assert.equal(r.data.user.departure_date, today);
    r = await claire.put(`/admin/users/${app.id('paul.faure')}`, { departure_date: '2024-05-31' });
    assert.equal(r.data.user.active, false, 'date passée : le compte se ferme');
    r = await claire.put(`/admin/users/${app.id('paul.faure')}`, { active: true, departure_date: '2024-05-31' });
    assert.deepEqual([r.data.user.active, r.data.user.departure_date], [true, null]);
    // Le dernier administrateur ne se retrouve jamais dehors
    app.db.prepare("UPDATE users SET departure_date = '2024-01-01' WHERE role = 'admin'").run();
    closeDepartedAccounts(app.db);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n, 1);
  }));

test('le mot de passe de la boîte d’envoi ne part pas vers un autre serveur', () => {
  const { db } = createTestDb();
  const mailer = createMailer({ env: {}, db });
  const s = { host: 'smtp.example.test', port: 465, secure: true, user: 'conges@example.test' };
  assert.equal(mailer.needsPassword(s), false, 'premier réglage : l’écran le demande déjà');
  mailer.saveSettings({ ...s, password: 'secret' });
  assert.equal(mailer.needsPassword({ ...s, from: 'AEROCLIM' }), false);
  for (const change of [{ host: 'ailleurs.example.test' }, { port: 587 }, { secure: false }, { user: 'autre@example.test' }]) {
    assert.equal(mailer.needsPassword({ ...s, ...change }), true, JSON.stringify(change));
  }
  assert.equal(mailer.needsPassword({ ...s, host: 'ailleurs.example.test', password: 'nouveau' }), false);
  mailer.close();
});

test('file d’envoi : une panne de la base n’arrête rien et n’envoie pas deux fois', async () => {
  const { db } = createTestDb();
  const mailer = fakeMailer();
  let broken = '';
  const flaky = {
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const st = db.prepare(sql);
      return { get: (...a) => st.get(...a), all: (...a) => st.all(...a), run: (...a) => { if (broken && sql.includes(broken)) throw new Error('database or disk is full'); return st.run(...a); } };
    },
  };
  const errors = [];
  const original = console.error;
  console.error = (m) => errors.push(m);
  try {
    const queue = createMailQueue({ db: flaky, mailer, retryDelays: [30] });
    broken = "status = 'sent'";
    const id = queue.enqueue({ to: 'a@example.test', subject: 'A', text: 'x', kind: 'notification' });
    await wait(120);
    assert.equal(mailer.sent.length, 1, 'parti une seule fois malgré plusieurs reprises');
    assert.equal(db.prepare('SELECT status FROM emails WHERE id = ?').get(id).status, 'queued');
    broken = '';
    await wait(120);
    assert.equal(mailer.sent.length, 1);
    assert.equal(db.prepare('SELECT status FROM emails WHERE id = ?').get(id).status, 'sent');
    // Si l'essai ne peut même pas être noté, le message ne part pas
    broken = 'attempts = attempts + 1';
    queue.enqueue({ to: 'b@example.test', subject: 'B', text: 'x', kind: 'notification' });
    await wait(80);
    assert.equal(mailer.sent.length, 1);
    broken = '';
    await wait(120);
    assert.deepEqual(mailer.sent.map((m) => m.to), ['a@example.test', 'b@example.test']);
    assert.ok(errors.length >= 2);
    await queue.stop();
  } finally {
    console.error = original;
  }
});

test('commentaires : caractères interdits retirés, export lisible et daté à l’heure de Paris', () =>
  withApp({}, async (app) => {
    const alice = await app.as('alice.bernard');
    const claire = await app.as('claire.durand');
    await alice.post('/requests', { type: 'cp', start_date: '2027-05-03', end_date: '2027-05-04', comment: 'Mariage\uFFFF de\u0000 ma sœur 🎉' });
    app.db.prepare("UPDATE leave_requests SET created_at = '2027-02-28 23:30:00'").run();
    // Un commentaire enregistré par une ancienne version est nettoyé à l'export
    app.db.prepare("UPDATE leave_requests SET admin_comment = 'D''accord\uFFFE'").run();
    const { buffer } = await claire.get('/admin/requests/export.xlsx?year=2027');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const row = wb.worksheets[0].getRow(6);
    assert.equal(row.getCell(9).value, 'Mariage de ma sœur 🎉');
    assert.equal(row.getCell(10).value, "D'accord");
    assert.equal(row.getCell(11).value, '01/03/2027');
  }));
