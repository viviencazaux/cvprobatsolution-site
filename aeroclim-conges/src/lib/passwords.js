'use strict';

const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { fail } = require('./errors');
const { slug } = require('./names');

const BCRYPT_ROUNDS = 11;

// Mots de passe refusés d'office : les premiers essayés par les robots.
const COMMON = new Set([
  'password1', 'password123', 'motdepasse1', 'motdepasse123', 'azerty123', 'azerty1234', 'azertyuiop1', 'qwerty123',
  'bonjour1', 'bonjour123', 'soleil123', 'abcd1234', 'abc12345', 'admin123', 'admin1234', 'welcome1', '1234567a', 'a1234567',
  '12345678a', 'a12345678', 'loulou123', 'marseille13', 'doudou123',
]);

const hash = (password) => bcrypt.hashSync(password, BCRYPT_ROUNDS);
// Mots de passe provisoires : tirés au hasard et à usage temporaire, un calcul plus léger suffit
// (sinon la création des comptes au premier démarrage prendrait plusieurs secondes).
const hashGenerated = (password) => bcrypt.hashSync(password, 8);
const verify = (password, stored) => bcrypt.compareSync(password, stored);

// Empreinte factice : quand l'identifiant n'existe pas, on fait le même calcul que pour un vrai compte,
// afin que le temps de réponse ne révèle pas quels identifiants existent.
const DUMMY_HASH = hash(crypto.randomBytes(16).toString('hex'));
const verifyDummy = (password) => {
  bcrypt.compareSync(password, DUMMY_HASH);
  return false;
};

/** Règles communes à tous les écrans qui définissent un mot de passe. */
function checkRules(password, user = null) {
  if (password.length < 8) fail(400, 'Le mot de passe doit contenir au moins 8 caractères.');
  if (password.length > 200) fail(400, 'Mot de passe trop long.');
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) fail(400, 'Le mot de passe doit contenir au moins une lettre et un chiffre.');
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) fail(400, 'Ce mot de passe est trop courant : choisissez-en un autre.');
  if (user) {
    // « prenom.nom1 », « Dupont77 » : ce sont les premiers essais de quelqu'un qui connaît la personne.
    const letters = slug(password).replace(/[^a-z]/g, '');
    const first = slug(user.first_name).replace(/-/g, '');
    const last = slug(user.last_name).replace(/-/g, '');
    if ([first, last, first + last, last + first].includes(letters)) fail(400, 'Ce mot de passe est trop facile à deviner : évitez votre nom et votre prénom.');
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

module.exports = { hash, hashGenerated, verify, verifyDummy, checkRules, generate, sha256, randomToken };
