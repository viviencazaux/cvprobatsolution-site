'use strict';

// Départs annoncés : le compte d'un salarié se ferme tout seul le lendemain de sa date de sortie.

const cal = require('./lib/calendar');
const { transaction } = require('./db');

/** Ferme les comptes dont la date de sortie est passée (jamais celui du dernier administrateur). Renvoie les comptes fermés. */
function closeDepartedAccounts(db, today = cal.todayStr()) {
  const gone = db.prepare('SELECT * FROM users WHERE active = 1 AND departure_date < ? ORDER BY id').all(today);
  const otherAdmins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?");
  const closed = [];
  transaction(db, () => {
    for (const u of gone) {
      if (u.role === 'admin' && !otherAdmins.get(u.id).n) continue;
      db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM password_tokens WHERE user_id = ?').run(u.id);
      db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (NULL, ?, ?)').run('user_departed', JSON.stringify({ id: u.id }));
      closed.push(u);
    }
  });
  return closed;
}

module.exports = { closeDepartedAccounts };
