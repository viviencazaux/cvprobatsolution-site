'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

// Liste des salariés transmise par le service clients AEROCLIM.
const EMPLOYEES = [
  ['ACHARD', 'Adrien'],
  ['ARFEUX', 'Louis'],
  ['BORGES', 'Tiago'],
  ['CORDONNIER', 'Elodie', 'admin'],
  ['DE ALMEIDA', 'Evane'],
  ['DELISSE', 'Fabien'],
  ['DESMAELE', 'Julien'],
  ['DIAZ', 'Mathieu'],
  ['DOUDOUX', 'Theo'],
  ['ESTESO', 'Yann'],
  ['FERNANDES', 'Christophe'],
  ['FOREST', 'Brian'],
  ['GARRIGOS', 'Enzo'],
  ['GILLES', 'Laurent'],
  ['GONCALVES', 'Alexandre'],
  ['GUECHI', 'Kamel'],
  ['GUTANU', 'Anatolie'],
  ['HAMDAOUI', 'Reda'],
  ['HAMOUMI', 'Yaniss'],
  ['HOANG', 'Bah'],
  ['HOFFMANN', 'Cyrielle'],
  ['HUBERT', 'Franck'],
  ['LEITES', 'Adrien'],
  ['LEREDDE', 'Evan'],
  ['LESTIENNE', 'Andre'],
  ['LESTIENNE', 'Valentin'],
  ['LORILLERE', 'Marc Olivier'],
  ['MENCHEZ', 'Emilie'],
  ['MONTAUT', 'Clement'],
  ['MORERA', 'Marco', 'admin'],
  ['NABAES', 'Jimmy'],
  ['PILOT', 'Julia'],
  ['PLANCHET', 'Julian'],
  ['PREVOST', 'Francois'],
  ['SALVADO', 'Bruno'],
  ['SIMPER', 'Teddy'],
  ['SOURIYAVONGSA', 'Sonesonphanh'],
  ['SOURIYAVONGSA', 'Sonephet'],
  ['TADDEI', 'Maud'],
  ['ZECCHETTI', 'Mickael'],
];

function slug(str) {
  return str
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function makeUsername(firstName, lastName) {
  return `${slug(firstName)}.${slug(lastName)}`;
}

function titleCase(str) {
  return str
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

// Mot de passe provisoire lisible (sans caractères ambigus : 0/O, 1/l/I)
function generatePassword() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[bytes[i] % alphabet.length];
  return `Aero-${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Crée les comptes initiaux si la base est vide.
 * Les mots de passe provisoires sont écrits dans un fichier CSV dans le dossier data/.
 */
function seedIfEmpty(db, dataDir, log = console.log) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return null;

  const insert = db.prepare(
    `INSERT INTO users (username, first_name, last_name, role, password_hash, must_change_password)
     VALUES (?, ?, ?, ?, ?, 1)`
  );
  const lines = ['Nom;Prénom;Identifiant;Mot de passe provisoire;Rôle'];
  db.exec('BEGIN');
  try {
    for (const [lastName, firstName, role = 'employee'] of EMPLOYEES) {
      const username = makeUsername(firstName, lastName);
      const password = generatePassword();
      const first = titleCase(firstName);
      insert.run(username, first, lastName, role, bcrypt.hashSync(password, 10));
      lines.push(`${lastName};${first};${username};${password};${role === 'admin' ? 'Administrateur' : 'Salarié'}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (!dataDir) return lines;
  const file = path.join(dataDir, 'identifiants-initiaux.csv');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, '﻿' + lines.join('\r\n') + '\r\n', { mode: 0o600 });
  log(`[seed] ${EMPLOYEES.length} comptes créés. Identifiants provisoires : ${file}`);
  return lines;
}

module.exports = { EMPLOYEES, seedIfEmpty, makeUsername, generatePassword, titleCase, slug };
