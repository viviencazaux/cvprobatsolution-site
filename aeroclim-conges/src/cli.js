'use strict';

// Outils d'administration en ligne de commande. L'application peut rester ouverte pendant leur utilisation.
//   node src/cli.js create-admin [Prénom] [NOM]       crée (ou promeut) un administrateur ; ce qui manque est demandé
//   node src/cli.js reset-password <identifiant>     génère un nouveau mot de passe provisoire
//   node src/cli.js admins | list                    liste les administrateurs, ou tous les comptes
//   node src/cli.js snapshot <fichier>               copie cohérente de la base (pour l'envoyer sur un serveur)

const path = require('node:path');
const readline = require('node:readline');
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const passwords = require('./lib/passwords');
const { makeUsername, titleCase } = require('./lib/names');
const { loadEmployees } = require('./employees-file');
const { seedIfEmpty, applyDefaultValidators } = require('./seed');
const { deliverSettings } = require('./requested-settings');
const { snapshot } = require('./backup');

/** Pose des questions au clavier : withPrompt(async (ask) => { const nom = await ask('Nom : '); … }) */
async function withPrompt(fn) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt) => {
    process.stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done) throw new Error('Saisie interrompue.');
    return value.replace(/\r$/, '');
  };
  try {
    return await fn(ask);
  } finally {
    rl.close();
  }
}

async function askRequired(ask, prompt) {
  for (;;) {
    const answer = (await ask(prompt)).trim();
    if (answer) return answer;
  }
}

async function askPassword(ask, user) {
  console.log('\nChoisissez le mot de passe : au moins 8 caractères, avec une lettre et un chiffre.');
  for (;;) {
    const password = await ask('Mot de passe : ');
    try {
      passwords.checkRules(password, user);
    } catch (err) {
      console.log(`${err.message} Recommencez.`);
      continue;
    }
    if ((await ask('Confirmez le mot de passe : ')) === password) return password;
    console.log('Les deux saisies ne correspondent pas, recommencez.');
  }
}

const COMMANDS = {
  async 'create-admin'(db, args) {
    console.log("\nCréation d'un compte administrateur (tous les droits).\n");
    const { firstName, lastName, username, hash } = await withPrompt(async (ask) => {
      const firstName = titleCase(args[0] || (await askRequired(ask, 'Prénom : ')));
      const lastName = (args.slice(1).join(' ') || (await askRequired(ask, 'Nom : '))).toUpperCase();
      const username = makeUsername(firstName, lastName);
      const hash = passwords.hashSync(await askPassword(ask, { username, first_name: firstName, last_name: lastName }));
      return { firstName, lastName, username, hash };
    });
    const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
    if (existing) {
      db.prepare("UPDATE users SET role = 'admin', active = 1, departure_date = NULL, password_hash = ?, must_change_password = 0, weak_password = 0 WHERE id = ?").run(hash, existing.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
      console.log(`\nCompte ${username} mis à jour : administrateur, nouveau mot de passe enregistré.`);
    } else {
      db.prepare("INSERT INTO users (username, first_name, last_name, role, password_hash, must_change_password) VALUES (?, ?, ?, 'admin', ?, 0)").run(username, firstName, lastName, hash);
      console.log(`\nCompte administrateur créé. Identifiant : ${username}`);
    }
    db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (NULL, ?, ?)').run('admin_created_cli', JSON.stringify({ username }));
  },
  'reset-password'(db, [username]) {
    const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username || '');
    if (!user) throw new Error(`Identifiant inconnu : ${username || '(vide)'}`);
    const password = passwords.generate();
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, weak_password = 0, active = 1, departure_date = NULL WHERE id = ?').run(passwords.hashGenerated(password), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    console.log(`Nouveau mot de passe provisoire pour ${user.username} : ${password}`);
  },
  admins(db, _args, config) {
    console.log(`\nAdministrateurs de la base ${config.dbFile} :`);
    for (const u of db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY last_name").all()) {
      console.log(`  - ${u.username} (${u.first_name} ${u.last_name})${u.active ? '' : ' [désactivé]'}`);
    }
  },
  list(db) {
    for (const u of db.prepare('SELECT * FROM users ORDER BY last_name, first_name').all()) {
      console.log(`${u.username.padEnd(36)} ${u.last_name} ${u.first_name}${u.role === 'admin' ? ' [admin]' : ''}${u.active ? '' : ' (désactivé)'}`);
    }
  },
  snapshot(db, [file]) {
    if (!file) throw new Error('Indiquez le fichier à créer.');
    console.log(`Copie de la base : ${snapshot(db, path.resolve(file))}`);
  },
};

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!COMMANDS[command]) {
    console.log('Usage : node src/cli.js create-admin [Prénom] [NOM] | reset-password <identifiant> | admins | list | snapshot <fichier>');
    return;
  }
  const config = loadConfig();
  const db = openDatabase(config.dbFile);
  try {
    const employees = loadEmployees(config.dataDir);
    seedIfEmpty(db, employees, config.dataDir);
    applyDefaultValidators(db, employees);
    deliverSettings(db, config.dataDir);
    await COMMANDS[command](db, args, config);
    if (command === 'create-admin') {
      deliverSettings(db, config.dataDir); // le compte créé peut être concerné
      COMMANDS.admins(db, [], config);
    }
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
