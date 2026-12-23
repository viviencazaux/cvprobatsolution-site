'use strict';

// Configuration : fichier .env facultatif (à côté de server.js) et variables d'environnement.

const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.join(__dirname, '..');

const address = (value) => (value || '').trim().replace(/\/+$/, '');

function loadConfig(env = process.env) {
  // Sous Windows, le fichier est parfois enregistré par erreur sous le nom « .env.txt » : on l'accepte aussi.
  const envFile = ['.env', '.env.txt'].map((f) => path.join(APP_DIR, f)).find((f) => fs.existsSync(f));
  if (envFile) process.loadEnvFile(envFile);
  const dataDir = path.resolve(env.DATA_DIR || path.join(APP_DIR, 'data'));
  return {
    version: require('../package.json').version,
    port: Number(env.PORT || 3000),
    dataDir,
    dbFile: path.join(dataDir, 'conges.db'),
    // Adresse définitive fixée à l'installation du serveur, et adresse provisoire utilisée tant que la première ne répond pas.
    appUrl: address(env.APP_URL),
    provisionalUrl: address(env.ADRESSE_PROVISOIRE),
    // Le cookie de connexion est réservé au HTTPS dès que l'application est servie en HTTPS ; ceci force ce réglage.
    secureCookies: String(env.COOKIE_SECURE || 'false') === 'true',
    openBrowser: env.OUVRIR_NAVIGATEUR === '1',
  };
}

module.exports = { loadConfig, APP_DIR };
