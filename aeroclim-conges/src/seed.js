'use strict';

// Création des comptes au premier démarrage, à partir de la liste des salariés.

const fs = require('node:fs');
const path = require('node:path');
const passwords = require('./lib/passwords');
const { transaction } = require('./db');

const CREDENTIALS_FILE = 'identifiants-initiaux.csv';

/**
 * Crée un compte par salarié si la base est vide.
 * Les mots de passe provisoires sont écrits dans data/identifiants-initiaux.csv, à supprimer une fois transmis.
 */
function seedIfEmpty(db, employees, dataDir, log = console.log) {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return null;
  if (!employees.length) {
    log('Aucun salarié à créer (fichier salaries.csv absent). Créez un administrateur avec « creer-admin-windows.bat ».');
    return null;
  }
  const insert = db.prepare(
    `INSERT INTO users (username, first_name, last_name, email, role, team, password_hash, must_change_password)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
  );
  const credentials = employees.map((e) => ({ ...e, password: passwords.generate() }));
  transaction(db, () => {
    for (const e of credentials) insert.run(e.username, e.first_name, e.last_name, e.email, e.role, e.team, passwords.hashGenerated(e.password));
  });

  if (dataDir) {
    const lines = ['Nom;Prénom;Identifiant;Mot de passe provisoire;Rôle'];
    for (const e of credentials) lines.push([e.last_name, e.first_name, e.username, e.password, e.role === 'admin' ? 'Administrateur' : 'Salarié'].join(';'));
    const file = path.join(dataDir, CREDENTIALS_FILE);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, '\ufeff' + lines.join('\r\n') + '\r\n', { mode: 0o600 });
    log(`${credentials.length} comptes créés. Identifiants provisoires : ${file}`);
  }
  return credentials;
}

/**
 * Valideurs proposés par défaut, tant qu'ils n'ont pas été choisis dans les Paramètres :
 * ceux de la liste des salariés, sinon ceux déjà utilisés le plus souvent dans les demandes.
 */
function applyDefaultValidators(db, employees) {
  const current = db.prepare("SELECT value FROM settings WHERE key = 'default_validator_id'").get();
  if (current?.value) return;
  const fromList = (rank) => {
    const e = employees.find((x) => x.validatorRank === rank && x.role === 'admin');
    return e ? db.prepare("SELECT id FROM users WHERE username = ? AND role = 'admin' AND active = 1").get(e.username)?.id : null;
  };
  const mostUsed = (column, exclude = 0) =>
    db
      .prepare(
        `SELECT r.${column} AS id FROM leave_requests r JOIN users u ON u.id = r.${column}
         WHERE u.role = 'admin' AND u.active = 1 AND u.id != ? GROUP BY r.${column} ORDER BY COUNT(*) DESC LIMIT 1`
      )
      .get(exclude)?.id;
  const first = fromList(1) || mostUsed('validator_id');
  if (!first) return;
  const second = fromList(2) || mostUsed('backup_validator_id', first);
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  set.run('default_validator_id', String(first));
  set.run('default_backup_validator_id', String(second || ''));
}

module.exports = { seedIfEmpty, applyDefaultValidators, CREDENTIALS_FILE };
