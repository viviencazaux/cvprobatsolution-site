'use strict';

// Démarrage de l'application AEROCLIM Congés.

const { execFile } = require('node:child_process');
const { loadConfig } = require('./src/config');
const { openDatabase } = require('./src/db');
const { createApp } = require('./src/app');
const { createMailer } = require('./src/mail/mailer');
const { createMailQueue } = require('./src/mail/queue');
const { loadEmployees } = require('./src/employees-file');
const { seedIfEmpty, applyDefaultValidators } = require('./src/seed');
const { dailyBackup } = require('./src/backup');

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

function backupNow() {
  try {
    dailyBackup(db, config.dataDir, console.log);
  } catch (err) {
    console.error(`Sauvegarde impossible : ${err.message}`);
  }
}

const server = app.listen(config.port, (err) => {
  if (err) return onListenError(err);
  const url = `http://localhost:${config.port}`;
  console.log(`AEROCLIM Congés ${config.version} démarré sur ${url}`);
  console.log(`Base de données : ${config.dbFile}`);
  console.log(`E-mails : ${mailer.enabled ? `envoyés par ${mailer.publicSettings().user || mailer.publicSettings().host}` : "désactivés, à configurer dans l'application (onglet Paramètres)"}`);
  queue.start();
  backupNow();
  setInterval(backupNow, 60 * 60 * 1000).unref();
  // Lanceur Windows : le navigateur s'ouvre une fois l'application prête, pas avant
  if (config.openBrowser && process.platform === 'win32') execFile('cmd', ['/c', 'start', '', url], () => {});
});

function onListenError(err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nL'application est déjà ouverte dans une autre fenêtre (port ${config.port} occupé).`);
    console.error("Fermez l'autre fenêtre noire, puis relancez ce fichier.\n");
  } else {
    console.error(err);
  }
  process.exit(1);
}
server.on('error', onListenError);

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  queue.stop();
  mailer.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  // Les navigateurs gardent des connexions ouvertes : on n'attend pas au-delà de quelques secondes
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 4000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
