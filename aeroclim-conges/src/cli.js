'use strict';

// Outil en ligne de commande de secours.
// Usage :
//   node src/cli.js reset-password <identifiant>   → génère un nouveau mot de passe provisoire
//   node src/cli.js list                            → liste les comptes

const path = require('node:path');
const bcrypt = require('bcryptjs');
const { openDatabase } = require('./db');
const { generatePassword } = require('./seed');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const db = openDatabase(path.join(DATA_DIR, 'conges.db'));
const [command, arg] = process.argv.slice(2);

if (command === 'reset-password' && arg) {
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(arg);
  if (!user) {
    console.error(`Identifiant inconnu : ${arg}`);
    process.exit(1);
  }
  const password = generatePassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, active = 1 WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  console.log(`Nouveau mot de passe provisoire pour ${user.username} : ${password}`);
} else if (command === 'list') {
  for (const u of db.prepare('SELECT username, first_name, last_name, role, active FROM users ORDER BY last_name').all()) {
    console.log(`${u.username.padEnd(36)} ${u.last_name} ${u.first_name}${u.role === 'admin' ? ' [admin]' : ''}${u.active ? '' : ' (désactivé)'}`);
  }
} else {
  console.log('Usage : node src/cli.js reset-password <identifiant> | list');
}
db.close();
