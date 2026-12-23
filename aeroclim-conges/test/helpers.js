'use strict';

// Outils communs aux tests : application de test avec des salariés fictifs, client HTTP, serveur d'e-mails factice.

const net = require('node:net');
const bcrypt = require('bcryptjs');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createMailQueue } = require('../src/mail/queue');
const { parseEmployees } = require('../src/employees-file');
const { seedIfEmpty, applyDefaultValidators } = require('../src/seed');

const EMPLOYEES_CSV = `Nom;Prénom;E-mail;Rôle;Valideur
DURAND;Claire;;Administrateur;1
MOREL;Hugo;;Administrateur;2
ABRIAL;Zoé;;Administrateur;
BERNARD;Alice;;Salarié;
PETIT;Karim;;;
ROUX;NINA;;;
FAURE;paul;;;
DE SOUZA;Ana Maria;;;
`;
const PASSWORD = 'Nouveau123';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4); // calcul léger : les tests ouvrent beaucoup de comptes

/** Boîte d'envoi factice : garde les messages en mémoire, ou échoue sur demande. */
function fakeMailer({ enabled = true } = {}) {
  const sent = [];
  const m = {
    enabled,
    sent,
    failWith: null,
    publicSettings: () => ({ host: 'smtp.test', port: 465, user: 'conges@example.test' }),
    async deliver(message) {
      if (m.failWith) throw m.failWith;
      sent.push(message);
    },
  };
  return m;
}

function createTestDb() {
  const db = openDatabase(':memory:');
  const employees = parseEmployees(EMPLOYEES_CSV);
  const credentials = seedIfEmpty(db, employees, null, () => {});
  applyDefaultValidators(db, employees);
  return { db, credentials: Object.fromEntries(credentials.map((c) => [c.username, c.password])) };
}

async function startApp({ mailer = fakeMailer(), config = {}, retryDelays } = {}) {
  const { db, credentials } = createTestDb();
  const queue = createMailQueue({ db, mailer, ...(retryDelays ? { retryDelays } : {}) });
  const app = createApp({ db, mailer, queue, config: { refusalMs: 0, ...config }, log: () => {} });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const id = (username) => db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;
  const setEmail = (username, email) => db.prepare('UPDATE users SET email = ? WHERE username = ?').run(email, username);
  return {
    db, base, mailer, queue, credentials, id, setEmail, ctx: app.locals.ctx,
    /** Client connecté, mot de passe provisoire déjà remplacé. */
    async as(username) {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE username = ?').run(PASSWORD_HASH, username);
      const c = client(base);
      expectStatus(await c.post('/login', { username, password: PASSWORD }), 200);
      return c;
    },
    client: () => client(base),
    close() {
      queue.stop();
      server.close();
      server.closeAllConnections();
    },
  };
}

function expectStatus(r, status) {
  if (r.status !== status) throw new Error(`Statut ${r.status} au lieu de ${status} : ${JSON.stringify(r.data)}`);
  return r;
}

/** Texte de la dernière notification reçue par une personne. */
const lastNotification = (app, username) =>
  app.db.prepare('SELECT message FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(app.id(username))?.message || '';

/** Petit client HTTP qui garde le cookie de session, comme un navigateur. `fixed` : en-têtes ajoutés à chaque requête. */
function client(base, fixed = {}) {
  let cookie = '';
  async function call(method, path, body, headers = {}) {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aeroclim', ...(cookie ? { Cookie: cookie } : {}), ...fixed, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const buffer = Buffer.from(await res.arrayBuffer());
    let data = null;
    try {
      data = JSON.parse(buffer.toString('utf8'));
    } catch {
      /* fichier ou réponse vide */
    }
    return { status: res.status, data, buffer, headers: res.headers, setCookie: set };
  }
  return {
    get: (p) => call('GET', p),
    post: (p, b = {}, h) => call('POST', p, b, h),
    put: (p, b) => call('PUT', p, b),
    patch: (p, b) => call('PATCH', p, b),
    del: (p) => call('DELETE', p),
    call,
    get cookie() {
      return cookie;
    },
  };
}

/** Vrai serveur SMTP minimal, pour vérifier l'envoi de bout en bout. */
function startSmtpServer({ rejectAuth = false } = {}) {
  const received = [];
  let connections = 0;
  const server = net.createServer((sock) => {
    connections++;
    let data = false;
    let buf = '';
    let mail = { from: '', to: [], body: '' };
    sock.on('error', () => {});
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      for (let i = buf.indexOf('\r\n'); i !== -1; i = buf.indexOf('\r\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) {
          if (line === '.') {
            data = false;
            received.push(mail);
            mail = { from: '', to: [], body: '' };
            sock.write('250 OK\r\n');
          } else mail.body += `${line}\n`;
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-test\r\n250 AUTH PLAIN\r\n');
        else if (cmd === 'AUTH') sock.write(rejectAuth ? '535-5.7.8 Username and Password not accepted.\r\n535 5.7.8 BadCredentials\r\n' : '235 OK\r\n');
        else if (cmd === 'MAIL') { mail.from = line; sock.write('250 OK\r\n'); }
        else if (cmd === 'RCPT') { mail.to.push(line); sock.write('250 OK\r\n'); }
        else if (cmd === 'DATA') { data = true; sock.write('354 go\r\n'); }
        else if (cmd === 'QUIT') sock.end('221 bye\r\n');
        else sock.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, received, close: () => server.close(), get connections() { return connections; } })));
}

const linkToken = (mail) => mail.text.match(/#\/mot-de-passe\?token=([\w-]+)/)[1];

module.exports = { EMPLOYEES_CSV, PASSWORD, fakeMailer, createTestDb, startApp, client, startSmtpServer, linkToken, lastNotification };
