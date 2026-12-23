'use strict';

/** « Éloïse » → « eloise », « DE SOUZA » → « de-souza » */
function slug(str) {
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Identifiant de connexion : prenom.nom */
function makeUsername(firstName, lastName) {
  return `${slug(firstName)}.${slug(lastName)}`;
}

/** « MARC OLIVIER » → « Marc Olivier », « jean-pierre » → « Jean-Pierre » */
function titleCase(str) {
  return String(str)
    .toLowerCase()
    .replace(/(^|[\s'’-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

/** Nom d'équipe : toujours écrit pareil, pour que « Travaux 5 » et « TRAVAUX  5 » soient la même équipe. */
const teamName = (str) => String(str || '').trim().replace(/\s+/g, ' ').toUpperCase();

const fullName = (u) => (u ? `${u.first_name} ${u.last_name}` : '');

module.exports = { slug, makeUsername, titleCase, teamName, fullName };
