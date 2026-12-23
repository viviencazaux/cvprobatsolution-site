'use strict';

// Qui valide les congés : administrateur retiré des valideurs, reprise de ses demandes, réglages livrés avec une mise à jour.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMailer } = require('../src/mail/mailer');
const { loadRequestedSettings, applyRequestedSettings } = require('../src/requested-settings');
const { reassignPending } = require('../src/routes/requests');
const { closeDepartedAccounts } = require('../src/departures');
const { createTestDb, startApp, lastNotification } = require('./helpers');

const CP = { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05' };
const REQUESTED = { hors_effectif: ['zoe.abrial'], valideurs: ['claire.durand', 'hugo.morel'], boite_envoi: 'conges.test@gmail.com' };
const withApp = async (options, fn) => {
  const app = await startApp(options);
  try {
    await fn(app);
  } finally {
    app.close();
  }
};
const settingsOf = (db) => Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));

test('un administrateur retiré des valideurs et de l’effectif garde ses accès, sans être proposé, prévenu ni compté', () =>
  withApp({ config: { appUrl: 'https://conges.example.test' } }, async (app) => {
    const { db } = app;
    applyRequestedSettings(db, REQUESTED, { env: {} });
    const [claireId, hugoId, zoeId] = ['claire.durand', 'hugo.morel', 'zoe.abrial'].map(app.id);
    app.setEmail('claire.durand', 'claire@example.test');
    app.setEmail('hugo.morel', 'hugo@example.test');
    app.setEmail('zoe.abrial', 'zoe@example.test');
    const [alice, claire, zoe] = [await app.as('alice.bernard'), await app.as('claire.durand'), await app.as('zoe.abrial')];

    let r = await alice.get('/validators');
    assert.deepEqual(r.data, { validators: [{ id: claireId, name: 'Claire DURAND' }, { id: hugoId, name: 'Hugo MOREL' }], defaultPrimary: claireId, defaultBackup: hugoId });
    assert.equal((await alice.post('/requests', { ...CP, validator_id: zoeId })).status, 400);
    r = await alice.post('/requests', CP);
    assert.deepEqual([r.data.request.validator_id, r.data.request.backup_validator_id], [claireId, hugoId]);
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => m.to).sort(), ['claire@example.test', 'hugo@example.test']);
    assert.equal(lastNotification(app, 'zoe.abrial'), '');
    assert.equal((await zoe.get('/session')).data.pendingToReview, 0);
    assert.equal((await claire.get('/session')).data.pendingToReview, 1);
    let home = (await zoe.get('/home')).data.admin;
    assert.deepEqual([home.pending, home.pendingCount], [[], 0]);

    // Tous ses accès restent : consulter, répondre, régler
    assert.equal((await zoe.get('/admin/requests/pending')).data.length, 1);
    assert.equal((await zoe.post(`/admin/requests/${r.data.request.id}/decide`, { decision: 'approved' })).status, 200);
    assert.equal((await zoe.get('/admin/settings')).status, 200);
    assert.equal((await zoe.get('/session')).data.user.can_validate, false);
    assert.equal((await claire.get('/session')).data.user.can_validate, true);
    assert.equal((await alice.get('/session')).data.user.can_validate, false);

    // Ni dans l'effectif, ni dans le planning, ni dans la paie
    home = (await claire.get('/home')).data.admin;
    assert.equal(home.withoutEmail, 5, 'les cinq salariés, sans compter les trois administrateurs');
    assert.equal((await claire.get('/admin/status')).data.users.active, 7);
    assert.deepEqual((await alice.get('/planning?from=2027-03-01&to=2027-03-31')).data.users.filter((u) => u.id === zoeId), []);
    const month = (await claire.get('/admin/payroll/2027-03')).data;
    assert.equal(month.rows.length, 7);
    assert.ok(!month.rows.some((x) => x.user.id === zoeId));
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(zoeId);
    assert.deepEqual((await claire.post('/admin/invite-all')).data.queued, ['Hugo MOREL'], 'pas d’invitation groupée');

    // La clôture de la paie ne prévient que les valideurs
    db.exec('DELETE FROM notifications');
    await claire.post('/admin/payroll/2027-03/close');
    assert.match(lastNotification(app, 'hugo.morel'), /mars 2027/);
    assert.equal(lastNotification(app, 'zoe.abrial'), '');
  }));

test('une personne retirée de la paie n’y revient pas, même avec une ancienne saisie', () =>
  withApp({}, async (app) => {
    const claire = await app.as('claire.durand');
    const zoeId = app.id('zoe.abrial');
    const rows = async (month) => (await claire.get(`/admin/payroll/${month}`)).data.rows.map((x) => x.user.id);
    for (const month of ['2027-02', '2027-03']) await claire.put(`/admin/payroll/${month}`, { entries: [{ user_id: zoeId, meals: 12 }] });
    await claire.post('/admin/payroll/2027-02/close');
    applyRequestedSettings(app.db, REQUESTED, { env: {} });
    assert.ok((await rows('2027-02')).includes(zoeId), 'un mois déjà clôturé reste tel quel');
    assert.ok(!(await rows('2027-03')).includes(zoeId));
    assert.equal((await claire.post('/admin/payroll/2027-03/close')).status, 200);
    assert.ok(!(await rows('2027-03')).includes(zoeId), 'la clôture fige ce qui est affiché');
    await claire.post('/admin/payroll/2027-02/reopen');
    assert.ok(!(await rows('2027-02')).includes(zoeId));
  }));

test('paramètres : choix des valideurs, demandes en attente reprises et annoncées en un seul message', () =>
  withApp({}, async (app) => {
    const [claireId, hugoId, zoeId] = ['claire.durand', 'hugo.morel', 'zoe.abrial'].map(app.id);
    const [alice, karim, claire] = [await app.as('alice.bernard'), await app.as('karim.petit'), await app.as('claire.durand')];
    const send = async (who, dates, first, second) => (await who.post('/requests', { type: 'cp', ...dates, validator_id: first, backup_validator_id: second })).data.request.id;
    const march = { start_date: '2027-03-01', end_date: '2027-03-05' };
    const april = { start_date: '2027-04-05', end_date: '2027-04-09' };
    const zoeThenHugo = await send(alice, march, zoeId, hugoId);
    const zoeAlone = await send(karim, march, zoeId, null);
    const hugoThenZoe = await send(alice, april, hugoId, zoeId);
    const hugoThenClaire = await send(karim, april, hugoId, claireId);
    app.db.exec('DELETE FROM notifications');

    const save = (body) => claire.put('/admin/settings', body);
    assert.match((await save({ validators: [] })).data.error, /au moins une personne/);
    assert.equal((await save({ validators: [claireId], defaultValidator: hugoId })).status, 400, 'le prioritaire doit être coché');
    let r = await save({ validators: [claireId, hugoId], defaultValidator: claireId, defaultBackup: hugoId });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.admins.map((a) => [a.id, a.canValidate]), [[claireId, true], [hugoId, true], [zoeId, false]]);

    const validators = (id) => Object.values({ ...app.db.prepare('SELECT validator_id, backup_validator_id FROM leave_requests WHERE id = ?').get(id) });
    assert.deepEqual(validators(zoeThenHugo), [claireId, hugoId], 'le valideur habituel remplace, le second choisi reste');
    assert.deepEqual(validators(zoeAlone), [claireId, null], 'pas de second valideur ajouté');
    assert.deepEqual(validators(hugoThenZoe), [hugoId, claireId]);
    assert.deepEqual(validators(hugoThenClaire), [hugoId, claireId], 'rien à changer');
    const told = app.db.prepare('SELECT u.username, n.message FROM notifications n JOIN users u ON u.id = n.user_id').all().map((n) => ({ ...n }));
    assert.deepEqual(told.map((n) => n.username), ['claire.durand'], 'un seul message, à la seule personne qui devient prioritaire');
    assert.match(told[0].message, /^2 demandes à valider\. Elles vous reviennent/);

    // Remettre quelqu'un valideur
    r = await save({ validators: [claireId, hugoId, zoeId, app.id('alice.bernard')] });
    assert.deepEqual(r.data.admins.map((a) => a.canValidate), [true, true, true], 'les trois administrateurs ; un simple salarié est ignoré');
    assert.deepEqual([r.data.defaultValidator, r.data.defaultBackup], [claireId, hugoId], 'l’ordre ne change pas');
    // « Personne d'autre » : le salarié n'a pas de second valideur présélectionné
    await save({ defaultBackup: '' });
    assert.equal((await alice.get('/validators')).data.defaultBackup, null);
    assert.equal((await alice.post('/requests', { type: 'maladie', start_date: '2027-05-03', end_date: '2027-05-03' })).data.request.backup_validator_id, null);
  }));

test('plus aucun valideur en poste : les autres administrateurs prennent le relais', () =>
  withApp({}, async (app) => {
    applyRequestedSettings(app.db, REQUESTED, { env: {} });
    const [claireId, hugoId, zoeId] = ['claire.durand', 'hugo.morel', 'zoe.abrial'].map(app.id);
    const [alice, zoe] = [await app.as('alice.bernard'), await app.as('zoe.abrial')];
    const r = await alice.post('/requests', CP);
    app.db.exec('DELETE FROM notifications');
    // Un valideur redevient salarié, l'autre part : la demande change de mains, sans jamais rester sans personne
    await zoe.put(`/admin/users/${claireId}`, { role: 'employee' });
    assert.match(lastNotification(app, 'hugo.morel'), /^Alice BERNARD demande : .* Elle vous revient/);
    app.db.prepare("UPDATE users SET departure_date = '2024-01-31' WHERE id = ?").run(hugoId);
    assert.deepEqual(closeDepartedAccounts(app.db).map((u) => u.username), ['hugo.morel']);
    reassignPending(app.ctx);
    assert.match(lastNotification(app, 'zoe.abrial'), /Elle vous revient/);
    assert.equal((await zoe.get('/session')).data.pendingToReview, 1);
    assert.equal((await zoe.get('/home')).data.admin.pending[0].id, r.data.request.id);
    assert.deepEqual((await alice.get('/validators')).data, { validators: [{ id: zoeId, name: 'Zoé ABRIAL' }], defaultPrimary: zoeId, defaultBackup: null });
  }));

test('réglages livrés avec une mise à jour : appliqués une seule fois, puis modifiables dans l’application', () => {
  const { db } = createTestDb();
  const id = (username) => db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;
  const flags = (username) => Object.values({ ...db.prepare('SELECT can_validate, on_planning FROM users WHERE username = ?').get(username) });
  const defaults = () => [settingsOf(db).default_validator_id, settingsOf(db).default_backup_validator_id];
  // Réglages laissés par une version précédente : l'ordre demandé les remplace
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  set.run('default_validator_id', String(id('zoe.abrial')));
  set.run('default_backup_validator_id', String(id('claire.durand')));

  applyRequestedSettings(db, REQUESTED, { env: {} });
  assert.deepEqual(flags('zoe.abrial'), [0, 0]);
  assert.deepEqual([flags('claire.durand'), flags('hugo.morel')], [[1, 1], [1, 1]]);
  assert.deepEqual(defaults(), [String(id('claire.durand')), String(id('hugo.morel'))]);
  // Tout compte créé ensuite dans l'application valide s'il est administrateur, comme avant
  db.exec("INSERT INTO users (username, first_name, last_name, role, password_hash) VALUES ('nouvel.admin', 'Nouvel', 'ADMIN', 'admin', '-')");
  assert.deepEqual(flags('nouvel.admin'), [1, 1]);

  // Changé dans l'application : un redémarrage ne revient pas en arrière
  db.prepare('UPDATE users SET can_validate = 1, on_planning = 1 WHERE username = ?').run('zoe.abrial');
  set.run('default_validator_id', String(id('hugo.morel')));
  set.run('smtp_user', 'autre@example.test');
  applyRequestedSettings(db, REQUESTED, { env: {} });
  assert.deepEqual(flags('zoe.abrial'), [1, 1]);
  assert.equal(defaults()[0], String(id('hugo.morel')));
  assert.equal(settingsOf(db).smtp_user, 'autre@example.test');

  // Une nouvelle demande, livrée plus tard, s'applique à son tour
  applyRequestedSettings(db, { ...REQUESTED, valideurs: ['hugo.morel'] }, { env: {} });
  assert.deepEqual(defaults(), [String(id('hugo.morel')), '']);
  assert.deepEqual(['claire.durand', 'hugo.morel', 'nouvel.admin'].map((u) => flags(u)[0]), [0, 1, 0], 'seules les personnes citées valident');
  // Compte absent, ou valideur qui n'est pas administrateur : rien n'est changé, et la consigne attend
  applyRequestedSettings(db, { valideurs: ['claire.durand', 'alice.bernard'], hors_effectif: ['inconnu.ici'] }, { env: {} });
  assert.deepEqual(defaults(), [String(id('hugo.morel')), '']);
  assert.equal(settingsOf(db)['requested_access_only:inconnu.ici'], undefined);
  // Compte créé avec le nom avant le prénom : c'est la même personne
  applyRequestedSettings(db, { hors_effectif: ['admin.nouvel'] }, { env: {} });
  assert.deepEqual(flags('nouvel.admin'), [0, 0]);
  applyRequestedSettings(db, {}, { env: {} });
});

test('adresse d’envoi livrée : le mot de passe déjà enregistré est gardé, sinon il reste à saisir', () => {
  const save = (db, s) => Object.entries(s).forEach(([k, v]) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`smtp_${k}`, v));
  const only = { boite_envoi: 'conges.test@gmail.com' };
  const open = (db, env = {}) => {
    applyRequestedSettings(db, only, { env });
    const mailer = createMailer({ env, db });
    const { host, port, secure, user, hasPassword } = mailer.publicSettings();
    const state = [host, port, secure, user, hasPassword, mailer.enabled];
    mailer.close();
    return state;
  };
  const gmail = ['smtp.gmail.com', 465, true, 'conges.test@gmail.com'];

  const already = createTestDb().db;
  save(already, { host: 'smtp.gmail.com', port: '465', secure: 'true', user: 'Conges.Test@gmail.com', password: 'abcdefghijklmnop' });
  assert.deepEqual(open(already).slice(4), [true, true], 'déjà réglée : rien ne change');

  assert.deepEqual(open(createTestDb().db), [...gmail, false, false], 'base neuve : adresse prête, mot de passe à saisir');

  const other = createTestDb().db;
  save(other, { host: 'ssl0.ovh.net', port: '465', secure: 'true', user: 'ancienne@example.test', password: 'secret', from: 'Ancienne <ancienne@example.test>' });
  assert.deepEqual(open(other), [...gmail, false, false], 'le mot de passe d’une autre boîte ne sert pas');
  assert.equal(settingsOf(other).smtp_from, '');

  const env = { SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'conges.test@gmail.com', SMTP_PASS: 'abcdefghijklmnop' };
  assert.deepEqual(open(createTestDb().db, env), [...gmail, true, true], 'réglée dans le fichier .env : conservée');

  assert.throws(() => applyRequestedSettings(createTestDb().db, { boite_envoi: 'conges@example.test' }, { env: {} }), /Gmail/);
});

test('boîte d’envoi sans mot de passe : aucun essai d’envoi, et l’écran dit ce qui manque', async () => {
  const { db } = createTestDb();
  applyRequestedSettings(db, REQUESTED, { env: {} });
  const mailer = createMailer({ env: {}, db, createTransport: () => ({ close() {}, sendMail: async () => ({}) }) });
  await withApp({ mailer }, async (app) => {
    app.setEmail('hugo.morel', 'hugo@example.test');
    const [alice, claire] = [await app.as('alice.bernard'), await app.as('claire.durand')];
    await alice.post('/requests', CP);
    assert.equal(app.queue.list()[0].status, 'skipped');
    const home = (await claire.get('/home')).data.admin;
    assert.deepEqual([home.mail.enabled, home.mail.address], [false, 'conges.test@gmail.com']);
    assert.match((await claire.post('/admin/test-email', { to: 'claire@example.test' })).data.error, /Il manque le mot de passe/);
    assert.equal((await alice.get('/session')).data.mailEnabled, false);
  });
});

test('reglages.json : lu dans le dossier de données puis dans celui de l’application, facultatif', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conges-reglages-'));
  const [data, app] = ['data', 'app'].map((d) => path.join(dir, d));
  fs.mkdirSync(data);
  fs.mkdirSync(app);
  assert.deepEqual(loadRequestedSettings(data, app), {});
  fs.writeFileSync(path.join(app, 'reglages.json'), `\ufeff${JSON.stringify(REQUESTED)}`);
  assert.deepEqual(loadRequestedSettings(data, app), REQUESTED);
  fs.writeFileSync(path.join(data, 'reglages.json'), '{"valideurs":["hugo.morel"]}');
  assert.deepEqual(loadRequestedSettings(data, app), { valideurs: ['hugo.morel'] });
  fs.rmSync(dir, { recursive: true, force: true });
});
