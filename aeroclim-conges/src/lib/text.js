'use strict';

// Textes reçus du navigateur : longueur bornée et caractères invisibles retirés.

// Caractères de commande et codes réservés : un fichier Excel qui en contient ne s'ouvre plus correctement.
const FORBIDDEN = /(?![\t\n\r])[\p{Cc}\uFFFE\uFFFF]/gu;

const clean = (value) => String(value ?? '').toWellFormed().replace(FORBIDDEN, '');

/** Texte libre, sans espaces autour, limité à `max` caractères. */
const readText = (value, max) => clean(String(value ?? '').slice(0, max * 4)).trim().slice(0, max).toWellFormed();

/**
 * Adresse e-mail plausible. La longueur est contrôlée avant l'expression régulière :
 * sur un texte très long, elle occuperait le serveur pendant plusieurs minutes.
 */
const isEmail = (value) => typeof value === 'string' && value.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

module.exports = { clean, readText, isEmail };
