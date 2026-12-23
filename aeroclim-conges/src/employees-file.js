'use strict';

// Liste initiale des salariés, lue dans le fichier « salaries.csv ».
// Ce fichier contient des données personnelles : il n'est pas enregistré dans le code source (voir .gitignore).
//
// Colonnes (séparées par des points-virgules) : Nom ; Prénom ; E-mail ; Rôle ; Valideur ; Équipe
//   Rôle     : « Administrateur » ou « Salarié » (par défaut)
//   Valideur : 1 = valideur prioritaire proposé par défaut, 2 = second valideur
//   Équipe   : une alerte signale les absences en même temps qu'une autre personne de l'équipe

const fs = require('node:fs');
const path = require('node:path');
const { makeUsername, titleCase, teamName, slug } = require('./lib/names');
const { isEmail } = require('./lib/text');

const FILE_NAME = 'salaries.csv';

/** Lit un fichier texte enregistré par Excel (Windows-1252) ou en UTF-8. */
function readText(file) {
  const buffer = fs.readFileSync(file);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\ufeff/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

function parseEmployees(text) {
  const rows = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (!rows.length) return [];
  const sep = (rows[0].match(/;/g) || []).length >= (rows[0].match(/,/g) || []).length ? ';' : ',';
  const cells = (l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
  const header = cells(rows[0]).map(slug);
  const col = (...names) => header.findIndex((h) => names.includes(h));
  const idx = { last: col('nom'), first: col('prenom'), email: col('e-mail', 'email', 'mail', 'adresse-e-mail'), role: col('role'), rank: col('valideur'), team: col('equipe', 'equipes') };
  if (idx.last === -1 || idx.first === -1) throw new Error('Le fichier salaries.csv doit avoir les colonnes « Nom » et « Prénom ».');
  const get = (c, i) => (i === -1 ? '' : c[i] || '');
  const list = [];
  const seen = new Set();
  for (const line of rows.slice(1)) {
    const c = cells(line);
    const last_name = get(c, idx.last).toUpperCase();
    const first_name = titleCase(get(c, idx.first));
    if (!last_name || !first_name) continue;
    const username = makeUsername(first_name, last_name);
    if (seen.has(username)) continue;
    seen.add(username);
    const email = get(c, idx.email);
    list.push({
      last_name,
      first_name,
      username,
      email: isEmail(email) ? email : null,
      role: /^admin/i.test(get(c, idx.role)) ? 'admin' : 'employee',
      team: teamName(get(c, idx.team)),
      validatorRank: Number(get(c, idx.rank)) || null,
    });
  }
  return list;
}

/** Cherche salaries.csv dans le dossier de données puis à côté de l'application. */
function loadEmployees(dataDir, appDir = path.join(__dirname, '..')) {
  for (const dir of [dataDir, appDir]) {
    const file = dir && path.join(dir, FILE_NAME);
    if (file && fs.existsSync(file)) return parseEmployees(readText(file));
  }
  return [];
}

module.exports = { parseEmployees, loadEmployees, FILE_NAME };
