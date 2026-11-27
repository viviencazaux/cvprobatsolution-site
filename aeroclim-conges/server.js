'use strict';

const path = require('node:path');
const { openDatabase } = require('./src/db');
const { createApp } = require('./src/app');
const { createMailer } = require('./src/mailer');
const { seedIfEmpty } = require('./src/seed');

// Charge la configuration du fichier .env s'il existe (SMTP, URL de l'application…)
// (sous Windows, le fichier est parfois enregistré par erreur sous le nom « .env.txt » : on l'accepte aussi)
for (const name of ['.env', '.env.txt']) {
  const file = path.join(__dirname, name);
  if (require('node:fs').existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const DB_FILE = path.join(DATA_DIR, 'conges.db');

const db = openDatabase(DB_FILE);
seedIfEmpty(db, DATA_DIR);

const mailer = createMailer({ db });
const app = createApp({
  db,
  mailer,
  secureCookies: String(process.env.COOKIE_SECURE || 'false') === 'true',
  appUrl: (process.env.APP_URL || '').replace(/\/$/, ''),
});

const server = app.listen(PORT, () => {
  console.log(`AEROCLIM Congés démarré sur http://localhost:${PORT}`);
  console.log(`Base de données : ${DB_FILE}`);
  console.log(
    `E-mails : ${mailer.enabled ? `activés (${mailer.publicSettings().host})` : "désactivés – à configurer dans l'application : Mon profil > Paramètres e-mail"}`
  );
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
