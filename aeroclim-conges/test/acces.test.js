'use strict';

// Connexion, sessions, première connexion, mot de passe oublié.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startApp, fakeMailer, linkToken, PASSWORD } = require('./helpers');

test('connexion : mauvais mot de passe, protection contre les autres sites, changement obligatoire', async () => {
  const app = await startApp();
  try {
    const c = app.client();
    assert.equal((await c.get('/session')).data.user, null);
    assert.equal((await c.post('/login', { username: 'alice.bernard', password: 'faux' })).status, 401);
    // Sans l'en-tête ajouté par l'application, la requête est refusée
    const forged = await c.call('POST', '/login', { username: 'alice.bernard', password: app.credentials['alice.bernard'] }, { 'X-Requested-With': '' });
    assert.equal(forged.status, 403);
    const ok = await c.post('/login', { username: 'Alice.Bernard', password: app.credentials['alice.bernard'] });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.user.password_hash, undefined, 'l’empreinte du mot de passe ne sort jamais du serveur');
    // Le mot de passe provisoire ne donne accès à rien d'autre
    assert.equal((await c.get('/home')).status, 403);
    assert.equal((await c.post('/requests', { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05' })).status, 403);
    assert.equal((await c.post('/me/password', { current: app.credentials['alice.bernard'], password: 'court1' })).status, 400);
    assert.equal((await c.post('/me/password', { current: app.credentials['alice.bernard'], password: 'azerty123' })).status, 400, 'mot de passe trop courant');
    assert.equal((await c.post('/me/password', { current: app.credentials['alice.bernard'], password: 'Alice.Bernard77' })).status, 400, 'nom et prénom');
    assert.equal((await c.post('/me/password', { current: app.credentials['alice.bernard'], password: 'pinguin-bleu-7' })).status, 200);
    assert.equal((await c.get('/home')).status, 200);
    assert.ok(app.db.prepare("SELECT last_login_at FROM users WHERE username = 'alice.bernard'").get().last_login_at);
  } finally {
    app.close();
  }
});

test('connexion avec l’adresse e-mail, sauf si deux comptes la partagent', async () => {
  const app = await startApp();
  try {
    app.setEmail('alice.bernard', 'commun@example.test');
    const c = app.client();
    assert.equal((await c.post('/login', { username: 'Commun@Example.test', password: app.credentials['alice.bernard'] })).status, 200);
    app.setEmail('karim.petit', 'commun@example.test');
    assert.equal((await app.client().post('/login', { username: 'commun@example.test', password: app.credentials['alice.bernard'] })).status, 401);
    assert.equal((await app.client().post('/login', { username: 'alice.bernard', password: app.credentials['alice.bernard'] })).status, 200);
  } finally {
    app.close();
  }
});

test('trop de tentatives : le compte est protégé, les autres personnes ne sont pas bloquées', async () => {
  const app = await startApp();
  try {
    const c = app.client();
    for (let i = 0; i < 8; i++) assert.equal((await c.post('/login', { username: 'alice.bernard', password: 'x' })).status, 401);
    assert.equal((await c.post('/login', { username: 'alice.bernard', password: app.credentials['alice.bernard'] })).status, 429);
    assert.equal((await c.post('/login', { username: 'karim.petit', password: app.credentials['karim.petit'] })).status, 200);
  } finally {
    app.close();
  }
});

test('sessions : empreinte seule en base, durée selon « rester connecté », déconnexion des autres appareils', async () => {
  const app = await startApp();
  try {
    const short = await app.as('alice.bernard');
    const token = short.cookie.split('=')[1];
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token = ?').get(token).n, 0, 'le jeton n’est pas lisible en base');
    const phone = app.client();
    const r = await phone.post('/login', { username: 'alice.bernard', password: PASSWORD, remember: true });
    assert.match(r.setCookie, /Max-Age=2592000/);
    assert.match(r.setCookie, /HttpOnly/);
    assert.match(r.setCookie, /SameSite=Lax/);
    assert.doesNotMatch(r.setCookie, /Secure/);
    assert.equal((await short.get('/me')).data.otherSessions, 1);
    assert.equal((await short.post('/me/sessions/close-others')).data.closed, 1);
    assert.equal((await phone.get('/me')).status, 401);
    assert.equal((await short.get('/me')).status, 200);
    await short.post('/logout');
    assert.equal((await short.get('/me')).status, 401);
    // Derrière le serveur HTTPS, le cookie est réservé au HTTPS
    const https = await app.client().call('POST', '/login', { username: 'alice.bernard', password: PASSWORD }, { 'X-Forwarded-Proto': 'https' });
    assert.match(https.setCookie, /Secure/);
  } finally {
    app.close();
  }
});

test('un compte désactivé est déconnecté et ne peut plus se connecter', async () => {
  const app = await startApp();
  try {
    const admin = await app.as('claire.durand');
    const emp = await app.as('alice.bernard');
    assert.equal((await admin.put(`/admin/users/${app.id('alice.bernard')}`, { active: false })).status, 200);
    assert.equal((await emp.get('/me')).status, 401);
    assert.equal((await app.client().post('/login', { username: 'alice.bernard', password: PASSWORD })).status, 401);
  } finally {
    app.close();
  }
});

test('première connexion : e-mail de confirmation puis création du mot de passe', async () => {
  const app = await startApp();
  try {
    app.setEmail('paul.faure', 'paul@example.test');
    const c = app.client();
    // Adresse inconnue : même réponse, aucun e-mail
    assert.equal((await c.post('/password/request', { purpose: 'activate', login: 'inconnu@example.test' })).status, 200);
    // Un identifiant ne suffit pas : il faut l'adresse enregistrée par l'administration
    assert.equal((await c.post('/password/request', { purpose: 'activate', login: 'paul.faure' })).status, 400);
    assert.equal((await c.post('/password/request', { purpose: 'activate', login: 'Paul@Example.test' })).status, 200);
    await app.queue.idle();
    assert.equal(app.mailer.sent.length, 1);
    const mail = app.mailer.sent[0];
    assert.equal(mail.to, 'paul@example.test');
    assert.match(mail.subject, /Créez votre mot de passe/);
    assert.ok(mail.text.includes(`${app.base}/#/mot-de-passe?token=`));
    assert.ok(mail.html.includes('/#/mot-de-passe?token='));
    const token = linkToken(mail);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM password_tokens WHERE token_hash = ?').get(token).n, 0, 'le lien n’est pas lisible en base');
    assert.equal(app.db.prepare('SELECT body_text FROM emails').get().body_text, null, 'ni dans le journal des e-mails');

    const check = await c.post('/password/check', { token });
    assert.deepEqual(check.data, { purpose: 'activate', first_name: 'Paul', username: 'paul.faure' });
    assert.equal((await c.post('/password/reset', { token, password: 'court' })).status, 400);
    const done = await c.post('/password/reset', { token, password: 'MonMotDePasse2027' });
    assert.equal(done.status, 200);
    assert.equal(done.data.user.must_change_password, false);
    assert.equal((await c.get('/home')).status, 200, 'connecté directement');
    // Lien à usage unique
    assert.equal((await c.post('/password/reset', { token, password: 'AutreMotDePasse9' })).status, 400);
    assert.equal((await app.client().post('/login', { username: 'paul@example.test', password: 'MonMotDePasse2027' })).status, 200);
  } finally {
    app.close();
  }
});

test('mot de passe oublié : lien par e-mail, expiration, ancien mot de passe invalidé', async () => {
  const app = await startApp();
  try {
    app.setEmail('nina.roux', 'nina@example.test');
    const c = app.client();
    assert.equal((await c.post('/password/request', { purpose: 'reset', login: 'nina.roux' })).status, 200);
    await app.queue.idle();
    const first = linkToken(app.mailer.sent[0]);
    app.db.prepare('UPDATE password_tokens SET expires_at = ?').run(Date.now() - 1000);
    assert.equal((await c.post('/password/check', { token: first })).status, 400);
    await c.post('/password/request', { purpose: 'reset', login: 'nina@example.test' });
    await app.queue.idle();
    const second = linkToken(app.mailer.sent[1]);
    assert.equal((await c.post('/password/reset', { token: second, password: 'NouveauSecret42' })).status, 200);
    assert.equal((await app.client().post('/login', { username: 'nina.roux', password: app.credentials['nina.roux'] })).status, 401);
    assert.equal((await app.client().post('/login', { username: 'nina.roux', password: 'NouveauSecret42' })).status, 200);
    assert.equal((await c.post('/password/check', { token: 'nimportequoi' })).status, 400);
  } finally {
    app.close();
  }
});

test('liens de mot de passe : une adresse de site falsifiée est refusée', async () => {
  const app = await startApp();
  try {
    app.setEmail('nina.roux', 'nina@example.test');
    const port = new URL(app.base).port;
    const body = JSON.stringify({ purpose: 'reset', login: 'nina@example.test' });
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/password/request', method: 'POST', headers: { Host: 'attaquant.example.com', 'Content-Type': 'application/json', 'X-Requested-With': 'aeroclim', 'Content-Length': Buffer.byteLength(body) } },
        (res) => res.resume().on('end', () => resolve(res.statusCode))
      );
      req.on('error', reject);
      req.end(body);
    });
    assert.equal(status, 503);
    await app.queue.idle();
    assert.equal(app.mailer.sent.length, 0);
  } finally {
    app.close();
  }
});

test('sans boîte d’envoi configurée, l’écran l’explique', async () => {
  const app = await startApp({ mailer: fakeMailer({ enabled: false }) });
  try {
    const r = await app.client().post('/password/request', { purpose: 'reset', login: 'nina.roux' });
    assert.equal(r.status, 503);
    assert.match(r.data.error, /pas encore configuré/);
  } finally {
    app.close();
  }
});
