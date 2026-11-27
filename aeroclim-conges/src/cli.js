'use strict';

// Outil en ligne de commande d'administration.
// Usage :
//   node src/cli.js create-admin <Prénom> <NOM>       → crée (ou promeut) un administrateur ; le mot de passe est demandé
//   node src/cli.js reset-password <identifiant>     → génère un nouveau mot de passe provisoire
//   node src/cli.js list                             → liste les comptes
// Le serveur peut rester démarré pendant l'utilisation de ces commandes.

const path = require('node:path');
const readline = require('node:readline');
const bcrypt = require('bcryptjs');
const { openDatabase } = require('./db');
const { generatePassword, makeUsername, titleCase, seedIfEmpty } = require('./seed');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

async function askPassword() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt) => {
    process.stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done) throw new Error('Saisie interrompue.');
    return value.replace(/\r$/, '');
  };
  try {
    for (;;) {
      const pwd = await ask('Mot de passe choisi : ');
      const confirm = await ask('Confirmez le mot de passe : ');
      if (pwd !== confirm) console.log('Les deux saisies ne correspondent pas, recommencez.');
      else if (pwd.length < 8 || !/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) console.log('Au moins 8 caractères, dont une lettre et un chiffre.');
      else return pwd;
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const db = openDatabase(path.join(DATA_DIR, 'conges.db'));
  seedIfEmpty(db, DATA_DIR);
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'create-admin' && args.length >= 2) {
      const firstName = titleCase(args[0]);
      const lastName = args.slice(1).join(' ').toUpperCase();
      const username = makeUsername(firstName, lastName);
      const password = await askPassword();
      const hash = bcrypt.hashSync(password, 10);
      const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
      if (existing) {
        db.prepare("UPDATE users SET role = 'admin', active = 1, password_hash = ?, must_change_password = 0 WHERE id = ?").run(hash, existing.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
        console.log(`Compte ${username} mis à jour : administrateur, nouveau mot de passe enregistré.`);
      } else {
        db.prepare(
          `INSERT INTO users (username, first_name, last_name, role, password_hash, must_change_password) VALUES (?, ?, ?, 'admin', ?, 0)`
        ).run(username, firstName, lastName, hash);
        console.log(`Compte administrateur créé. Identifiant : ${username}`);
      }
      db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (NULL, ?, ?)').run('admin_created_cli', JSON.stringify({ username }));
    } else if (command === 'reset-password' && args[0]) {
      const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(args[0]);
      if (!user) {
        console.error(`Identifiant inconnu : ${args[0]}`);
        process.exitCode = 1;
        return;
      }
      const password = generatePassword();
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, active = 1 WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      console.log(`Nouveau mot de passe provisoire pour ${user.username} : ${password}`);
    } else if (command === 'admins') {
      const admins = db.prepare("SELECT username, first_name, last_name, active FROM users WHERE role = 'admin' ORDER BY last_name").all();
      for (const u of admins) console.log(`  - ${u.username} (${u.first_name} ${u.last_name})${u.active ? '' : ' [désactivé]'}`);
    } else if (command === 'list') {
      for (const u of db.prepare('SELECT username, first_name, last_name, role, active FROM users ORDER BY last_name').all()) {
        console.log(`${u.username.padEnd(36)} ${u.last_name} ${u.first_name}${u.role === 'admin' ? ' [admin]' : ''}${u.active ? '' : ' (désactivé)'}`);
      }
    } else {
      console.log('Usage : node src/cli.js create-admin <Prénom> <NOM> | reset-password <identifiant> | admins | list');
    }
  } finally {
    db.close();
  }
}

main();
