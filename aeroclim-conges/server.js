'use strict';

// Démarrage de l'application AEROCLIM Congés.

const { execFile } = require('node:child_process');
const http = require('node:http');
const { loadConfig } = require('./src/config');
const { openDatabase } = require('./src/db');
const { createApp } = require('./src/app');
const { createMailer } = require('./src/mail/mailer');
const { createMailQueue } = require('./src/mail/queue');
const { loadEmployees } = require('./src/employees-file');
const { seedIfEmpty, applyDefaultValidators } = require('./src/seed');
const { dailyBackup } = require('./src/backup');
const { closeDepartedAccounts } = require('./src/departures');

const config = loadConfig();
const db = openDatabase(config.dbFile);

try {
  const employees = loadEmployees(config.dataDir);
  seedIfEmpty(db, employees, config.dataDir);
  applyDefaultValidators(db, employees);
} catch (err) {
  console.error(`Liste des salariés non lue : ${err.message}`);
}

const mailer = createMailer({ db });
const queue = createMailQueue({ db, mailer, log: console.log });
const app = createApp({ db, mailer, queue, config });

/** Entretien, au démarrage puis chaque heure : sauvegarde du jour et comptes des salariés partis. */
function upkeep() {
  const attempt = (what, fn) => {
    try {
      return fn();
    } catch (err) {
      console.error(`${what} impossible : ${err.message}`);
      return [];
    }
  };
  attempt('Sauvegarde', () => dailyBackup(db, config.dataDir, console.log));
  for (const u of attempt('Fermeture des comptes', () => closeDepartedAccounts(db))) console.log(`Compte fermé à la date de sortie : ${u.username}`);
}

const url = `http://localhost:${config.port}`;
// Lanceur Windows : le navigateur s'ouvre une fois l'application prête, pas avant
function openBrowser() {
  if (config.openBrowser && process.platform === 'win32') execFile('cmd', ['/c', 'start', '', url], () => {});
}

const server = app.listen(config.port, (err) => {
  if (err) return onListenError(err);
  console.log(`AEROCLIM Congés ${config.version} démarré sur ${url}`);
  console.log(`Base de données : ${config.dbFile}`);
  console.log(`E-mails : ${mailer.enabled ? `envoyés par ${mailer.publicSettings().user || mailer.publicSettings().host}` : "désactivés, à configurer dans l'application (onglet Paramètres)"}`);
  queue.start();
  app.locals.ctx.address.start();
  upkeep();
  setInterval(upkeep, 60 * 60 * 1000).unref();
  openBrowser();
  server.on('error', (e) => console.error(e)); // une fois ouverte, une erreur passagère du réseau n'arrête pas l'application
});

/** Le port est déjà pris : par cette même application, par une version précédente restée ouverte, ou par un autre programme. */
async function onListenError(err) {
  if (err.code !== 'EADDRINUSE') {
    console.error(err);
    process.exit(1);
  }
  const running = await health();
  if (running?.version === config.version) {
    console.log("\nL'application est déjà ouverte dans une autre fenêtre noire : elle s'affiche dans votre navigateur.");
    openBrowser();
  } else if (running?.ok) {
    console.log("\nUne ancienne version de l'application tourne encore dans une autre fenêtre noire.");
    console.log('Fermez cette autre fenêtre, puis relancez ce fichier.');
  } else {
    console.log(`\nUn autre programme utilise déjà le port ${config.port} de cet ordinateur. Fermez-le, puis relancez ce fichier.`);
  }
  setTimeout(() => process.exit(1), 500); // laisse au navigateur le temps de s'ouvrir
}

function health() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: config.port, path: '/health', timeout: 3000 }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d)).on('end', () => {
        try {
          resolve(JSON.parse(text));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy()).on('error', () => resolve(null));
  });
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  // Au-delà de quelques secondes, on n'attend plus : ni les navigateurs qui gardent leur connexion ouverte, ni un e-mail trop lent
  setTimeout(finish, 4000).unref();
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeIdleConnections();
  await Promise.all([closed, queue.stop()]);
  finish();
}
function finish() {
  mailer.close();
  db.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', shutdown); // fenêtre noire fermée sous Windows
