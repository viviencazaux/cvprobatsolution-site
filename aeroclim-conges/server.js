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
const { deliverSettings } = require('./src/requested-settings');
const { reassignPending } = require('./src/routes/requests');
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
deliverSettings(db, config.dataDir);

const mailer = createMailer({ db });
const queue = createMailQueue({ db, mailer, log: console.log });
const app = createApp({ db, mailer, queue, config });
const { ctx } = app.locals;

/** Entretien, au démarrage puis chaque heure : sauvegarde du jour, comptes des salariés partis, demandes adressées à un ancien valideur. */
function upkeep({ starting = false } = {}) {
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
  // Sans message au démarrage : après une mise à jour, les autres valideurs ont déjà ces demandes dans « À valider »
  attempt('Reprise des demandes en attente', () => reassignPending(ctx, { quiet: starting }));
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
  const mailbox = mailer.publicSettings()?.user || mailer.publicSettings()?.host;
  console.log(`E-mails : ${mailer.enabled ? `envoyés par ${mailbox}` : mailbox ? `il manque le mot de passe de ${mailbox}, à saisir dans l'application (onglet Paramètres)` : "désactivés, à configurer dans l'application (onglet Paramètres)"}`);
  queue.start();
  ctx.address.start();
  upkeep({ starting: true });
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
