'use strict';

// Vérifications faites par les fichiers « …-windows.bat » avant de lancer quoi que ce soit :
// version de Node.js, puis composants installés (sauf avec l'option --version-seule).
// Ce fichier doit rester lisible par une très ancienne version de Node.js : pas de syntaxe récente ici.

var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;

var APP_DIR = path.join(__dirname, '..');
var MINIMUM = [22, 13]; // première version où la base de données intégrée (node:sqlite) est disponible sans option

function stop(message) {
  console.log('\n' + message + '\n');
  process.exit(1);
}

function checkVersion() {
  var v = process.versions.node.split('.').map(Number);
  if (v[0] > MINIMUM[0] || (v[0] === MINIMUM[0] && v[1] >= MINIMUM[1])) return;
  stop(
    'La version de Node.js installée (' + process.versions.node + ') est trop ancienne.\n' +
      'Téléchargez la version « LTS » sur https://nodejs.org/fr, installez-la, puis relancez ce fichier.'
  );
}

/** Vrai si chaque composant présent est exactement celui prévu par cette version de l'application. */
function componentsReady() {
  var packages = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package-lock.json'), 'utf8')).packages;
  return Object.keys(packages).every(function (dir) {
    if (!dir || packages[dir].dev || packages[dir].optional) return true;
    try {
      return JSON.parse(fs.readFileSync(path.join(APP_DIR, dir, 'package.json'), 'utf8')).version === packages[dir].version;
    } catch (err) {
      return false;
    }
  });
}

function tryInstall() {
  // Sous Windows, « npm » est un fichier .cmd : il faut passer par l'interpréteur de commandes
  var r = spawnSync('npm ci --omit=dev --no-audit --no-fund', { cwd: APP_DIR, stdio: 'inherit', shell: true });
  return r.status === 0 && componentsReady();
}

function installComponents() {
  console.log('Installation des composants, une minute environ (connexion Internet nécessaire)...\n');
  if (tryInstall()) return;
  // Un antivirus ou une installation interrompue peut avoir laissé un dossier que npm ne sait pas nettoyer
  console.log('\nNouvel essai, à partir de zéro...\n');
  try {
    fs.rmSync(path.join(APP_DIR, 'node_modules'), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (err) {
    console.log(err.message);
  }
  if (tryInstall()) return;
  stop(
    "Les composants n'ont pas pu être installés.\n" +
      "Vérifiez la connexion Internet et fermez les autres fenêtres noires de l'application, puis relancez ce fichier.\n" +
      'Si le problème persiste, envoyez une capture de cette fenêtre.'
  );
}

checkVersion();
if (process.argv.indexOf('--version-seule') === -1 && !componentsReady()) installComponents();
