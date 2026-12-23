'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'employee' CHECK (role IN ('employee', 'admin')),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  hire_date TEXT,
  cp_days_per_year REAL NOT NULL DEFAULT 25,
  rtt_days_per_year REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  start_date TEXT NOT NULL,
  start_period TEXT NOT NULL DEFAULT 'full' CHECK (start_period IN ('full', 'pm')),
  end_date TEXT NOT NULL,
  end_period TEXT NOT NULL DEFAULT 'full' CHECK (end_period IN ('full', 'am')),
  days REAL NOT NULL,
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'refused', 'cancelled')),
  admin_comment TEXT,
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leave_user ON leave_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_leave_dates ON leave_requests(start_date, end_date);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  link TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);

CREATE TABLE IF NOT EXISTS payroll_months (
  month TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'closed')),
  closed_by INTEGER REFERENCES users(id),
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS payroll_entries (
  month TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meals REAL NOT NULL DEFAULT 0,
  overtime_25 REAL NOT NULL DEFAULT 0,
  overtime_50 REAL NOT NULL DEFAULT 0,
  bonus_amount REAL NOT NULL DEFAULT 0,
  bonus_label TEXT,
  travel_days REAL NOT NULL DEFAULT 0,
  trip_count REAL NOT NULL DEFAULT 0,
  advance REAL NOT NULL DEFAULT 0,
  abs_cp REAL NOT NULL DEFAULT 0,
  abs_rtt REAL NOT NULL DEFAULT 0,
  abs_maladie REAL NOT NULL DEFAULT 0,
  abs_familial REAL NOT NULL DEFAULT 0,
  abs_sans_solde REAL NOT NULL DEFAULT 0,
  abs_autre REAL NOT NULL DEFAULT 0,
  absence_details TEXT,
  comment TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (month, user_id)
);

CREATE TABLE IF NOT EXISTS password_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('reset', 'activate')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- File d'envoi et journal des e-mails (le contenu est effacé dès que l'e-mail est parti)
CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  body_text TEXT,
  body_html TEXT,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_emails_queue ON emails(status, next_attempt_at);
`;

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  keepPreviousVersion(db, file);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Mises à jour du schéma pour les bases déjà créées par une version précédente. Aucune donnée n'est perdue :
// on ajoute seulement ce qui manque, puis on note la version atteinte (PRAGMA user_version).
const SCHEMA_VERSION = 4;

/** Avant la toute première ouverture par une nouvelle version, garde une copie de la base telle quelle. */
function keepPreviousVersion(db, file) {
  if (file === ':memory:' || db.prepare('PRAGMA user_version').get().user_version >= SCHEMA_VERSION) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) return;
  const copy = path.join(path.dirname(file), 'sauvegardes', `avant-version-${SCHEMA_VERSION}.db`);
  if (fs.existsSync(copy)) return;
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  db.prepare('VACUUM INTO ?').run(copy);
}

function migrate(db) {
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const addColumn = (table, name, definition) => {
    if (!columns(table).includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  };
  const version = db.prepare('PRAGMA user_version').get().user_version;

  addColumn('leave_requests', 'validator_id', 'INTEGER REFERENCES users(id)');
  addColumn('leave_requests', 'backup_validator_id', 'INTEGER REFERENCES users(id)');
  addColumn('leave_requests', 'created_by', 'INTEGER REFERENCES users(id)');
  addColumn('leave_requests', 'batch_id', 'TEXT');
  addColumn('users', 'on_planning', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('users', 'can_validate', 'INTEGER NOT NULL DEFAULT 1'); // ne concerne que les administrateurs
  addColumn('users', 'team', "TEXT NOT NULL DEFAULT ''");
  addColumn('users', 'last_login_at', 'TEXT');
  addColumn('users', 'departure_date', 'TEXT');
  addColumn('users', 'weak_password', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('payroll_months', 'cp_unit', 'TEXT');
  addColumn('sessions', 'ttl', 'INTEGER NOT NULL DEFAULT 43200000');
  db.exec('CREATE INDEX IF NOT EXISTS idx_leave_batch ON leave_requests(batch_id)');

  if (version < 2) {
    transaction(db, () => {
      // Les jetons de session étaient enregistrés en clair : on ne garde plus que leur empreinte.
      const update = db.prepare('UPDATE sessions SET token = ? WHERE token = ?');
      for (const { token } of db.prepare('SELECT token FROM sessions').all()) {
        update.run(crypto.createHash('sha256').update(token).digest('hex'), token);
      }
      // Date de dernière connexion, reprise du journal d'activité
      db.exec(`UPDATE users SET last_login_at = (
        SELECT MAX(created_at) FROM audit_log a WHERE a.user_id = users.id AND a.action IN ('login', 'account_activated', 'password_reset_by_link')
      ) WHERE last_login_at IS NULL`);
      db.exec('PRAGMA user_version = 2');
    });
  }
  if (version < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { openDatabase, transaction, SCHEMA_VERSION };
