'use strict';

// Envoi réel des e-mails, file d'attente, réglages Gmail.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, startSmtpServer, createTestDb, fakeMailer } = require('./helpers');
const { createMailer, explainError, normalizeSettings } = require('../src/mail/mailer');
const { createMailQueue } = require('../src/mail/queue');

const smtpError = (message, extra = {}) => Object.assign(new Error(message), extra);

test('réglage dans l’application puis envoi réel, sur une seule connexion', async () => {
  const smtp = await startSmtpServer();
  const { db } = createTestDb();
  const mailer = createMailer({ env: {}, db });
  const app = await startApp({ mailer });
  try {
    // startApp a sa propre base : on y branche la boîte d'envoi par l'écran de réglage
    const real = createMailer({ env: {}, db: app.db });
    Object.assign(mailer, { saveSettings: real.saveSettings, deliver: real.deliver, publicSettings: real.publicSettings });
    Object.defineProperty(mailer, 'enabled', { get: () => real.enabled });
    const claire = await app.as('claire.durand');
    assert.equal((await claire.post('/admin/test-email', { to: 'x@example.test' })).status, 400);
    let r = await claire.put('/admin/mail-settings', { host: '127.0.0.1', port: smtp.port, secure: false, user: 'conges@example.test', password: 'secret-de-test' });
    assert.equal(r.status, 200);
    assert.equal(r.data.enabled, true);
    assert.equal(r.data.settings.hasPassword, true);
    assert.equal(r.data.settings.password, undefined, 'le mot de passe n’est jamais renvoyé');
    r = await claire.post('/admin/test-email', { to: 'destinataire@example.test' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(smtp.received[0].to[0], /destinataire@example\.test/);
    assert.match(smtp.received[0].from, /conges@example\.test/);
    assert.match(smtp.received[0].body, /multipart\/alternative/);
    assert.match(smtp.received[0].body, /Content-ID: <logo-aeroclim>/i);

    app.setEmail('claire.durand', 'claire@example.test');
    app.setEmail('paul.faure', 'paul@example.test');
    const paul = await app.as('paul.faure');
    assert.equal((await paul.post('/requests', { type: 'cp', start_date: '2027-05-03', end_date: '2027-05-04' })).status, 201);
    await app.queue.idle();
    const to = smtp.received.slice(1).map((m) => m.to.join()).join(' ');
    assert.match(to, /claire@example\.test/);
    assert.match(to, /paul@example\.test/);
    assert.equal(smtp.connections, 1, 'la connexion est réutilisée');
    r = await claire.get('/admin/emails');
    assert.equal(r.data.list.filter((e) => e.status === 'sent').length, 3);
    real.close();
  } finally {
    app.close();
    smtp.close();
  }
});

test('mot de passe refusé : message clair', async () => {
  const smtp = await startSmtpServer({ rejectAuth: true });
  const { db } = createTestDb();
  const mailer = createMailer({ env: {}, db });
  mailer.saveSettings({ host: '127.0.0.1', port: smtp.port, secure: false, user: 'x@example.test', password: 'mauvais' });
  await assert.rejects(mailer.deliver({ to: 'a@example.test', subject: 's', text: 't' }), (err) => /mot de passe refusé/.test(explainError(err)));
  mailer.close();
  smtp.close();
});

test('file d’attente : nouvelle tentative après une panne, arrêt sur adresse refusée, reprise après correction', async () => {
  const { db } = createTestDb();
  const mailer = fakeMailer();
  const queue = createMailQueue({ db, mailer, retryDelays: [20, 20] });
  const status = (id) => db.prepare('SELECT status, attempts, last_error, body_text FROM emails WHERE id = ?').get(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  mailer.failWith = smtpError('connect ECONNREFUSED', { code: 'ESOCKET' });
  const a = queue.enqueue({ to: 'a@example.test', subject: 'A', text: 'bonjour', kind: 'notification' });
  const b = queue.enqueue({ to: 'b@example.test', subject: 'B', text: 'bonjour', kind: 'notification' });
  await wait(10);
  assert.equal(status(a).status, 'queued');
  assert.match(status(a).last_error, /Impossible de joindre/);
  assert.equal(status(b).attempts, 0, 'serveur en panne : on n’essaie pas les suivants');
  mailer.failWith = null;
  await wait(120);
  assert.equal(status(a).status, 'sent');
  assert.equal(status(a).body_text, null, 'le contenu est effacé une fois envoyé');
  assert.equal(status(b).status, 'sent');

  mailer.failWith = smtpError('550 5.1.1 User unknown', { code: 'EENVELOPE' });
  const c = queue.enqueue({ to: 'faux@example.test', subject: 'C', text: 'bonjour', kind: 'notification' });
  await wait(30);
  assert.equal(status(c).status, 'failed');
  assert.equal(queue.stats().failed, 1);
  mailer.failWith = null;
  assert.equal(queue.retryFailed(), 1);
  await queue.idle();
  assert.equal(status(c).status, 'sent');

  // Un lien de mot de passe périmé n'est pas envoyé
  const d = queue.enqueue({ to: 'd@example.test', subject: 'D', text: 'lien', kind: 'reset', ttl: -1 });
  await queue.idle();
  assert.equal(status(d).status, 'failed');
  assert.equal(status(d).body_text, null);
  queue.stop();
});

test('sans boîte d’envoi : les e-mails sont notés « non envoyés », rien ne bloque', () => {
  const { db } = createTestDb();
  const queue = createMailQueue({ db, mailer: fakeMailer({ enabled: false }) });
  queue.enqueue({ to: 'a@example.test', subject: 'A', text: 'x', kind: 'notification' });
  assert.equal(queue.list()[0].status, 'skipped');
  queue.stop();
});

test('adresse Gmail : serveur de Gmail imposé, espaces du mot de passe d’application retirés', () => {
  const s = normalizeSettings({ host: 'ssl0.ovh.net', port: 465, secure: true, user: 'entreprise@gmail.com', password: 'abcd efgh ijkl mnop' });
  assert.equal(s.host, 'smtp.gmail.com');
  assert.equal(s.password, 'abcdefghijklmnop');
  // Un mauvais réglage déjà enregistré est corrigé au démarrage
  const { db } = createTestDb();
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries({ host: 'ssl0.ovh.net', port: '465', secure: 'true', user: 'entreprise@gmail.com', password: 'x y' })) set.run(`smtp_${k}`, v);
  const mailer = createMailer({ env: {}, db });
  assert.equal(mailer.publicSettings().host, 'smtp.gmail.com');
  mailer.close();
});

test('erreurs Gmail expliquées', () => {
  assert.match(explainError(smtpError('Invalid login: 534-5.7.9 Application-specific password required', { code: 'EAUTH' })), /mot de passe d'application/);
  assert.match(explainError(smtpError('Invalid login: 535-5.7.8 Username and Password not accepted', { code: 'EAUTH' })), /refusé/);
  assert.match(explainError(smtpError('Missing credentials for "PLAIN"', { code: 'EAUTH' })), /Aucun mot de passe/);
  assert.match(explainError(smtpError('getaddrinfo ENOTFOUND smtp.x', { code: 'EDNS' })), /Impossible de joindre/);
});
