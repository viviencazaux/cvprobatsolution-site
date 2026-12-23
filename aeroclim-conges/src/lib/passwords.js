'use strict';

const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { fail } = require('./errors');
const { slug } = require('./names');

const BCRYPT_ROUNDS = 11;
const COMPANY = 'aeroclim';

// Mots de passe refusés d'office : les premiers essayés par les robots.
const COMMON = new Set([
  'password1', 'password123', 'motdepasse1', 'motdepasse123', 'azerty123', 'azerty1234', 'azertyuiop1', 'qwerty123',
  'bonjour1', 'bonjour123', 'soleil123', 'abcd1234', 'abc12345', 'admin123', 'admin1234', 'welcome1', '1234567a', 'a1234567',
  '12345678a', 'a12345678', 'loulou123', 'marseille13', 'doudou123',
]);

// Un seul calcul à la fois : chacun occupe le processeur par tranches de 100 ms au plus, entre lesquelles l'application
// répond aux autres. Sans cela, quarante connexions simultanées la figeraient plusieurs secondes.
const MAX_WAITING = 80;
let waiting = 0;
let previous = Promise.resolve();
function oneAtATime(compute) {
  if (waiting >= MAX_WAITING) fail(503, 'Trop de connexions en même temps. Réessayez dans quelques secondes.');
  waiting++;
  const result = previous.then(compute).finally(() => waiting--);
  previous = result.catch(() => {});
  return result;
}

const hash = (password) => oneAtATime(() => bcrypt.hash(password, BCRYPT_ROUNDS));
const verify = (password, stored) => oneAtATime(() => bcrypt.compare(password, stored));

// Versions immédiates, pour ce qui se passe hors de l'application web (premier démarrage, ligne de commande).
const hashSync = (password) => bcrypt.hashSync(password, BCRYPT_ROUNDS);
// Mots de passe provisoires du premier démarrage : tirés au hasard et à usage temporaire, un calcul plus léger suffit.
const hashGenerated = (password) => bcrypt.hashSync(password, 8);

// Empreinte factice : quand l'identifiant n'existe pas, on fait le même calcul que pour un vrai compte.
const DUMMY_HASH = hashSync(crypto.randomBytes(16).toString('hex'));
const verifyDummy = async (password) => {
  await verify(password, DUMMY_HASH);
  return false;
};

/** Règles communes à tous les écrans qui définissent un mot de passe. */
function checkRules(password, user = null) {
  if (password.length < 8) fail(400, 'Le mot de passe doit contenir au moins 8 caractères.');
  if (password.length > 200) fail(400, 'Mot de passe trop long.');
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) fail(400, 'Le mot de passe doit contenir au moins une lettre et un chiffre.');
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) fail(400, 'Ce mot de passe est trop courant : choisissez-en un autre.');
  // « Aeroclim2027 », « prenom.nom1 », « Dupont77 » : ce sont les premiers essais de quelqu'un qui connaît l'entreprise ou la personne.
  const letters = slug(password).replace(/[^a-z]/g, '');
  const names = user ? [user.first_name, user.last_name].map((n) => slug(n).replace(/-/g, '')) : [];
  const guesses = [COMPANY, ...names, names.join(''), names.toReversed().join(''), ...names.map((n) => n + COMPANY), ...names.map((n) => COMPANY + n)];
  if (letters && guesses.includes(letters)) fail(400, "Ce mot de passe est trop facile à deviner : évitez votre nom, votre prénom et le nom de l'entreprise.");
}

/** Vrai si un mot de passe déjà en service ne respecterait plus les règles (pour conseiller d'en changer). */
function isWeak(password, user) {
  try {
    checkRules(password, user);
    return false;
  } catch {
    return true;
  }
}

/** Mot de passe provisoire lisible, sans caractères ambigus (0/O, 1/l/I). */
function generate() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < 8) {
    const byte = crypto.randomBytes(1)[0];
    // Rejette les valeurs qui fausseraient le tirage
    if (byte < Math.floor(256 / alphabet.length) * alphabet.length) out += alphabet[byte % alphabet.length];
  }
  return `Aero-${out.slice(0, 4)}-${out.slice(4)}`;
}

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

module.exports = { hash, hashSync, hashGenerated, verify, verifyDummy, checkRules, isWeak, generate, sha256, randomToken };
