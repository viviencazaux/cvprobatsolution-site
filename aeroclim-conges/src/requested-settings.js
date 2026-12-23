'use strict';

// Réglages demandés à la livraison, lus dans « reglages.json » et appliqués au démarrage, sur une base neuve comme existante.
// Chacun ne s'applique qu'une fois : ce qui est changé ensuite dans l'application est conservé.
// Ce fichier contient des identifiants : comme salaries.csv, il n'est pas enregistré dans le code source (voir .gitignore).
//
//   hors_effectif : comptes qui gardent leurs accès, sans valider les congés ni figurer dans le planning et la paie
//   valideurs     : qui valide les congés, le prioritaire puis le second ; les autres administrateurs ne sont plus proposés
//   maj_fiches    : date de la liste salaries.csv dont on reprend les adresses e-mail et les équipes pour les comptes existants
//   equipes       : changements d'équipe, { "prenom.nom": "TRAVAUX 3" }
//   boite_envoi   : adresse Gmail qui envoie les messages ; son mot de passe se saisit dans Paramètres

const fs = require('node:fs');
const path = require('node:path');
const { transaction } = require('./db');
const { presetGmail } = require('./mail/mailer');
const { teamName } = require('./lib/names');
const { loadEmployees } = require('./employees-file');

const FILE_NAME = 'reglages.json';

/** Cherche reglages.json dans le dossier de données puis à côté de l'application. */
function loadRequestedSettings(dataDir, appDir = path.join(__dirname, '..')) {
  for (const dir of [dataDir, appDir]) {
    const file = dir && path.join(dir, FILE_NAME);
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
  }
  return {};
}

/** « prenom.nom » comparé mot à mot : le compte est retrouvé même s'il a été créé avec le nom avant le prénom. */
const words = (username) => [...new Set(username.toLowerCase().split(/[.\s-]+/))].sort().join(' ');

/** Applique ce qui ne l'a pas encore été. Un compte qui n'existe pas encore est traité au démarrage suivant. */
function applyRequestedSettings(db, requested, { env = process.env, employees = [] } = {}) {
  const read = db.prepare('SELECT value FROM settings WHERE key = ?');
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  const log = db.prepare("INSERT INTO audit_log (user_id, action, details) VALUES (NULL, 'settings_delivered', ?)");
  const adminNamed = db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND role = 'admin' AND active = 1");
  const names = (value) => (Array.isArray(value) ? value.map(String) : []);
  /** Exécute une consigne si sa valeur a changé depuis la dernière fois, puis retient cette valeur. */
  const once = (key, value, apply) => {
    if (!value || read.get(key)?.value === value) return;
    transaction(db, () => {
      if (apply() === false) return;
      write.run(key, value);
      log.run(JSON.stringify({ [key]: value }));
    });
  };

  for (const username of names(requested.hors_effectif)) {
    once(`requested_access_only:${username}`, 'oui', () => {
      const accounts = db.prepare('SELECT id, username FROM users').all().filter((u) => words(u.username) === words(username));
      if (!accounts.length) return false;
      for (const { id } of accounts) db.prepare('UPDATE users SET can_validate = 0, on_planning = 0 WHERE id = ?').run(id);
    });
  }
  const validators = names(requested.valideurs).slice(0, 2);
  once('requested_validators', validators.join(','), () => {
    const users = validators.map((username) => adminNamed.get(username));
    if (!users.every(Boolean)) return false;
    db.prepare('UPDATE users SET can_validate = 0').run();
    for (const u of users) db.prepare('UPDATE users SET can_validate = 1 WHERE id = ?').run(u.id);
    write.run('default_validator_id', String(users[0].id));
    write.run('default_backup_validator_id', String(users[1]?.id || ''));
  });
  once('requested_details', String(requested.maj_fiches || ''), () => {
    if (!employees.length) return false;
    const accounts = db.prepare('SELECT id, username, email, team FROM users').all();
    for (const e of employees) {
      const user = accounts.find((u) => u.username === e.username) || accounts.find((u) => words(u.username) === words(e.username));
      if (!user) continue;
      // Une case vide dans la liste n'efface rien
      const email = e.email || user.email;
      db.prepare('UPDATE users SET email = ?, team = ? WHERE id = ?').run(email, e.team || user.team, user.id);
      // Un lien de mot de passe parti à l'ancienne adresse ne doit plus fonctionner
      if (email !== user.email) db.prepare('DELETE FROM password_tokens WHERE user_id = ?').run(user.id);
    }
  });
  for (const [username, team] of Object.entries(requested.equipes || {})) {
    once(`requested_team:${username}`, teamName(team), () => db.prepare('UPDATE users SET team = ? WHERE username = ?').run(teamName(team), username).changes > 0);
  }
  once('requested_mailbox', String(requested.boite_envoi || ''), () => presetGmail(db, requested.boite_envoi, env));
}

/** Lecture et application au démarrage. Un fichier illisible ne bloque jamais l'application. */
function deliverSettings(db, dataDir) {
  try {
    applyRequestedSettings(db, loadRequestedSettings(dataDir), { employees: loadEmployees(dataDir) });
  } catch (err) {
    console.error(`${FILE_NAME} non appliqué : ${err.message}`);
  }
}

module.exports = { loadRequestedSettings, applyRequestedSettings, deliverSettings };
