-- Schéma de la version 1.x, tel qu'il était sur les postes : sert à vérifier que la mise à jour ne perd rien.
CREATE TABLE users (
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

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE leave_requests (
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
CREATE INDEX idx_leave_user ON leave_requests(user_id);
CREATE INDEX idx_leave_dates ON leave_requests(start_date, end_date);

CREATE TABLE balance_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  counter TEXT NOT NULL CHECK (counter IN ('cp', 'rtt')),
  period INTEGER NOT NULL,
  days REAL NOT NULL,
  reason TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  link TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_notif_user ON notifications(user_id, is_read);

CREATE TABLE payroll_months (
  month TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'closed')),
  closed_by INTEGER REFERENCES users(id),
  closed_at TEXT
);

CREATE TABLE payroll_entries (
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

CREATE TABLE password_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('reset', 'activate')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Colonnes ajoutées en cours de version 1
ALTER TABLE leave_requests ADD COLUMN validator_id INTEGER REFERENCES users(id);
ALTER TABLE leave_requests ADD COLUMN backup_validator_id INTEGER REFERENCES users(id);
