'use strict';

// Sauvegardes de la base : une copie par jour dans data/sauvegardes (30 jours conservés), et copie à télécharger.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const cal = require('./lib/calendar');

const KEEP = 30;
const KEEP_PREVIOUS_MS = 90 * 24 * 60 * 60 * 1000;
const DIR_NAME = 'sauvegardes';
const PATTERN = /^conges-\d{4}-\d{2}-\d{2}\.db$/;

/** Copie cohérente de la base, même pendant que l'application est utilisée. */
function snapshot(db, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  fs.chmodSync(tmp, 0o600); // données personnelles : lisible par le seul utilisateur de l'application
  fs.rmSync(file, { force: true });
  fs.renameSync(tmp, file);
  return file;
}

function listBackups(dataDir) {
  const dir = path.join(dataDir, DIR_NAME);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => PATTERN.test(f)).sort();
}

/** Sauvegarde du jour (si elle n'existe pas encore) et suppression des plus anciennes. */
function dailyBackup(db, dataDir, log = () => {}) {
  const dir = path.join(dataDir, DIR_NAME);
  const file = path.join(dir, `conges-${cal.todayStr()}.db`);
  if (fs.existsSync(file)) return null;
  snapshot(db, file);
  const all = listBackups(dataDir);
  for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(dir, old), { force: true });
  // Copie faite avant le passage à une nouvelle version : elle ne sert que si la mise à jour s'est mal passée
  for (const f of fs.readdirSync(dir).filter((name) => /^avant-version-\d+\.db$/.test(name))) {
    if (fs.statSync(path.join(dir, f)).mtimeMs < Date.now() - KEEP_PREVIOUS_MS) fs.rmSync(path.join(dir, f), { force: true });
  }
  log(`Sauvegarde du jour : ${file}`);
  return file;
}

/** Retire d'une copie de la base ce qui vient des essais : demandes, paie, notifications, journaux. Les comptes et les réglages restent. */
function clearTrialData(file) {
  const db = new DatabaseSync(file);
  try {
    const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
    const trial = ['leave_requests', 'balance_adjustments', 'notifications', 'payroll_entries', 'payroll_months', 'emails', 'audit_log', 'sessions', 'password_tokens'];
    db.exec(trial.filter((t) => existing.has(t)).map((t) => `DELETE FROM ${t};`).join(' ') + ' VACUUM;');
  } finally {
    db.close();
  }
}

/**
 * Copie destinée à être téléchargée puis conservée ailleurs : on en retire les sessions ouvertes, les liens
 * de mot de passe et le mot de passe de la boîte d'envoi.
 */
function exportCopy(db) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aeroclim-'));
  const file = path.join(dir, 'copie.db');
  try {
    snapshot(db, file);
    const copy = new DatabaseSync(file);
    copy.exec("DELETE FROM sessions; DELETE FROM password_tokens; DELETE FROM settings WHERE key = 'smtp_password'; UPDATE emails SET body_text = NULL, body_html = NULL; VACUUM;");
    copy.close();
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { snapshot, dailyBackup, listBackups, exportCopy, DIR_NAME, clearTrialData };
