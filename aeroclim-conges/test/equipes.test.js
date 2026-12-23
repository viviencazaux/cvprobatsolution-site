'use strict';

// Équipes : adresses et équipes livrées, alerte quand un coéquipier est absent en même temps, sans jamais bloquer.

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseEmployees } = require('../src/employees-file');
const { applyRequestedSettings } = require('../src/requested-settings');
const { createTestDb, startApp, lastNotification } = require('./helpers');

const CP = { type: 'cp', start_date: '2027-03-08', end_date: '2027-03-12' };

test('coéquipier absent en même temps : alerte pour le salarié et les valideurs, demande toujours possible', async () => {
  const app = await startApp();
  try {
    app.setEmail('claire.durand', 'claire@example.test');
    const [claire, alice, karim, nina] = [await app.as('claire.durand'), await app.as('alice.bernard'), await app.as('karim.petit'), await app.as('nina.roux')];
    // « travaux  5 » et « TRAVAUX 5 » : même équipe
    assert.equal((await claire.put(`/admin/users/${app.id('alice.bernard')}`, { team: 'TRAVAUX 5' })).data.user.team, 'TRAVAUX 5');
    assert.equal((await claire.put(`/admin/users/${app.id('karim.petit')}`, { team: ' travaux  5 ' })).data.user.team, 'TRAVAUX 5');
    assert.equal((await claire.put(`/admin/users/${app.id('karim.petit')}`, { email: '' })).data.user.team, 'TRAVAUX 5', 'une autre modification garde l’équipe');

    const first = (await alice.post('/requests', CP)).data.request;
    assert.doesNotMatch(lastNotification(app, 'claire.durand'), /même équipe/);
    // Demande en attente : signalée aux valideurs, pas au coéquipier
    let p = (await karim.post('/requests/preview', { ...CP, start_date: '2027-03-12', end_date: '2027-03-12' })).data;
    assert.deepEqual([p.teammates, p.blocking], [[], false]);
    p = (await claire.post('/requests/preview', { ...CP, user_id: app.id('karim.petit') })).data;
    assert.deepEqual(p.teammates.map((t) => [t.name, t.status]), [['Alice BERNARD', 'pending']]);

    await claire.post(`/admin/requests/${first.id}/decide`, { decision: 'approved' });
    p = (await karim.post('/requests/preview', CP)).data;
    assert.deepEqual([p.team, p.teammates.map((t) => t.name), p.colleagues, p.blocking], ['TRAVAUX 5', ['Alice BERNARD'], [], false]);
    assert.equal(p.teammates[0].type, undefined, 'le motif reste confidentiel');
    // Hors de l'équipe : simple information, pas d'alerte
    p = (await nina.post('/requests/preview', CP)).data;
    assert.deepEqual([p.teammates, p.colleagues.map((c) => c.name)], [[], ['Alice BERNARD']]);

    assert.equal((await karim.post('/requests', CP)).status, 201, 'jamais bloquée');
    for (const v of ['claire.durand', 'hugo.morel']) assert.match(lastNotification(app, v), /même équipe \(TRAVAUX 5\) : Alice BERNARD, absence acceptée du 08\/03\/2027 au 12\/03\/2027/);
    await app.queue.idle();
    assert.match(app.mailer.sent.at(-1).text, /Alerte équipe TRAVAUX 5/);
    const card = (await claire.get('/admin/requests/pending')).data[0];
    assert.deepEqual([card.teammates.map((t) => t.name), card.others], [['Alice BERNARD'], []]);
    assert.equal((await claire.post(`/admin/requests/${card.id}/decide`, { decision: 'approved' })).status, 200);
  } finally {
    app.close();
  }
});

test('demi-journées : l’un le matin, l’autre l’après-midi, pas d’alerte', async () => {
  const app = await startApp();
  try {
    app.db.exec("UPDATE users SET team = 'TRAVAUX 1' WHERE username IN ('alice.bernard', 'karim.petit')");
    const [alice, karim, claire] = [await app.as('alice.bernard'), await app.as('karim.petit'), await app.as('claire.durand')];
    const day = { type: 'cp', start_date: '2027-03-08', end_date: '2027-03-08' };
    const r = (await alice.post('/requests', { ...day, end_period: 'am' })).data.request;
    await claire.post(`/admin/requests/${r.id}/decide`, { decision: 'approved' });
    assert.equal((await karim.post('/requests/preview', { ...day, start_period: 'pm' })).data.teammates.length, 0);
    assert.equal((await karim.post('/requests/preview', day)).data.teammates.length, 1);
  } finally {
    app.close();
  }
});

test('adresses et équipes livrées : reprises une seule fois dans les comptes existants', () => {
  const { db } = createTestDb();
  const read = (u) => Object.values({ ...db.prepare('SELECT email, team FROM users WHERE username = ?').get(u) });
  db.exec("UPDATE users SET email = 'garde@example.test' WHERE username = 'nina.roux'");
  const employees = parseEmployees('Nom;Prénom;E-mail;Rôle;Valideur;Équipe\nBERNARD;Alice;alice@example.test;;;Travaux 2\nROUX;Nina;;;;\nINCONNU;Jean;jean@example.test;;;BUREAU\n');
  const deliver = () => applyRequestedSettings(db, { maj_fiches: '2026-12-23' }, { env: {}, employees });
  deliver();
  assert.deepEqual(read('alice.bernard'), ['alice@example.test', 'TRAVAUX 2']);
  assert.deepEqual(read('nina.roux'), ['garde@example.test', ''], 'une case vide n’efface rien');
  db.exec("UPDATE users SET email = 'nouvelle@example.test', team = 'BUREAU' WHERE username = 'alice.bernard'");
  deliver();
  assert.deepEqual(read('alice.bernard'), ['nouvelle@example.test', 'BUREAU'], 'les changements faits dans l’application restent');
  // Changement d'équipe livré ensuite : une seule personne est touchée, une seule fois
  const move = () => applyRequestedSettings(db, { maj_fiches: '2026-12-23', equipes: { 'nina.roux': 'travaux 3' } }, { env: {}, employees });
  move();
  assert.deepEqual([read('nina.roux')[1], read('alice.bernard')[1]], ['TRAVAUX 3', 'BUREAU']);
  db.exec("UPDATE users SET team = 'TRAVAUX 1' WHERE username = 'nina.roux'");
  move();
  assert.equal(read('nina.roux')[1], 'TRAVAUX 1');
});
