'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../src/lib/calendar');
const leaveTypes = require('../src/leave-types');
const { makeUsername, titleCase } = require('../src/lib/names');
const { describeRequest, frDays } = require('../src/lib/format');
const { parseEmployees } = require('../src/employees-file');
const { createTestDb } = require('./helpers');

test('jours fériés 2026 (Pâques, Ascension, Pentecôte)', () => {
  const h = cal.frenchHolidays(2026);
  assert.equal(h['2026-04-06'], 'Lundi de Pâques');
  assert.equal(h['2026-05-14'], 'Ascension');
  assert.equal(h['2026-05-25'], 'Lundi de Pentecôte');
  assert.equal(Object.keys(h).length, 11);
});

test('« aujourd’hui » suit l’heure de Paris, même sur un serveur réglé en temps universel', () => {
  assert.equal(cal.todayStr(new Date('2026-12-31T23:30:00Z')), '2027-01-01'); // 0 h 30 à Paris (hiver)
  assert.equal(cal.todayStr(new Date('2026-07-14T21:59:00Z')), '2026-07-14'); // 23 h 59 à Paris (été)
  assert.equal(cal.todayStr(new Date('2026-07-14T22:01:00Z')), '2026-07-15');
});

test('jours ouvrés : week-ends, jours fériés et demi-journées', () => {
  assert.equal(cal.countWorkingDays('2026-05-11', '2026-05-15'), 4); // jeudi 14 = Ascension
  assert.equal(cal.countWorkingDays('2026-03-02', '2026-03-09'), 6);
  assert.equal(cal.countWorkingDays('2026-03-02', '2026-03-02', 'pm'), 0.5);
  assert.equal(cal.countWorkingDays('2026-03-02', '2026-03-04', 'pm', 'am'), 2);
  assert.equal(cal.countWorkingDays('2026-03-07', '2026-03-08'), 0);
});

test('congés payés en jours ouvrables (règle BTP), autres absences en jours ouvrés', () => {
  const ouvrables = { cpDayMode: 'ouvrables' };
  const ouvres = { cpDayMode: 'ouvres' };
  assert.equal(leaveTypes.countDays(ouvrables, 'cp', '2027-03-01', '2027-03-07'), 6);
  assert.equal(leaveTypes.countDays(ouvres, 'cp', '2027-03-01', '2027-03-07'), 5);
  assert.equal(leaveTypes.countDays(ouvrables, 'maladie', '2027-03-01', '2027-03-07'), 5);
  assert.equal(leaveTypes.countDays(ouvrables, 'cp', '2027-03-06', '2027-03-06'), 1); // samedi seul
  assert.equal(leaveTypes.countDays(ouvrables, 'cp', '2027-07-12', '2027-07-17'), 5); // 14 juillet exclu
});

test('réglages par défaut : jours ouvrables, pas de RTT', () => {
  const { db } = createTestDb();
  const st = leaveTypes.leaveSettings(db);
  assert.equal(st.cpDayMode, 'ouvrables');
  assert.ok(!st.enabledTypes.includes('rtt'));
  assert.ok(st.enabledTypes.includes('cp') && st.enabledTypes.includes('maladie'));
});

test('compteurs : jours pris, à venir et en attente, sans calcul de droits', () => {
  const { db } = createTestDb();
  const user = db.prepare("SELECT * FROM users WHERE username = 'alice.bernard'").get();
  const add = db.prepare("INSERT INTO leave_requests (user_id, type, start_date, end_date, days, status) VALUES (?, ?, ?, ?, ?, ?)");
  add.run(user.id, 'cp', '2027-02-01', '2027-02-06', 6, 'approved');
  add.run(user.id, 'cp', '2027-08-02', '2027-08-07', 6, 'approved');
  add.run(user.id, 'cp', '2027-09-01', '2027-09-01', 1, 'pending');
  add.run(user.id, 'cp', '2027-10-01', '2027-10-01', 1, 'refused');
  add.run(user.id, 'maladie', '2027-03-01', '2027-03-02', 2, 'approved');
  add.run(user.id, 'cp', '2026-12-28', '2027-01-02', 5, 'approved');
  const c = leaveTypes.computeCounters(db, user, 2027, '2027-06-01');
  assert.deepEqual(c.byType.cp, { taken: 6, upcoming: 6, pending: 1 });
  assert.deepEqual(c.byType.maladie, { taken: 2, upcoming: 0, pending: 0 });
  assert.equal(c.remaining, undefined);
});

test('textes en français : périodes, demi-journées, pluriels', () => {
  const r = { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05', start_period: 'full', end_period: 'full', days: 5 };
  assert.equal(describeRequest(r), 'Congés payés du 01/03/2027 au 05/03/2027 – 5 jours');
  assert.equal(describeRequest({ ...r, end_date: '2027-03-01', start_period: 'pm', days: 0.5 }), 'Congés payés le 01/03/2027 (après-midi) – 0,5 jour');
  assert.equal(describeRequest({ ...r, end_date: '2027-03-01', end_period: 'am', days: 0.5 }), 'Congés payés le 01/03/2027 (matin) – 0,5 jour');
  assert.equal(frDays(1.5), '1,5 jour');
  assert.equal(frDays(2), '2 jours');
});

test('identifiants prenom.nom', () => {
  assert.equal(makeUsername('Marc Olivier', 'LEFÈVRE'), 'marc-olivier.lefevre');
  assert.equal(makeUsername('Éva', "DE L'ÉTANG"), 'eva.de-l-etang');
  assert.equal(titleCase('JEAN-PIERRE'), 'Jean-Pierre');
});

test('liste des salariés : colonnes, rôles, valideurs, doublons, fichier enregistré par Excel', () => {
  const list = parseEmployees('Nom;Prénom;E-mail;Rôle;Valideur\r\nMARTIN;élodie;e.martin@example.test;Administrateur;1\r\nMARTIN;Élodie;;;\r\nLOPEZ;Ana;pas-une-adresse;Salarié;\r\n;;;;\r\n');
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { last_name: 'MARTIN', first_name: 'Élodie', username: 'elodie.martin', email: 'e.martin@example.test', role: 'admin', team: '', validatorRank: 1 });
  assert.equal(list[1].email, null);
  assert.equal(parseEmployees('nom,prenom\nDUPONT,Luc').length, 1);
  assert.throws(() => parseEmployees('Prénom;Âge\nLuc;30'), /colonnes/);
});
