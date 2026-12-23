'use strict';

const { fail } = require('./errors');

/**
 * Compteur de tentatives en mémoire : au plus `max` par clé pendant `windowMs`.
 * Une tentative est comptée avant d'être traitée : des requêtes envoyées toutes en même temps ne passent pas entre les mailles.
 * Les clés expirées sont supprimées au fil de l'eau (la mémoire reste bornée même en cas d'attaque).
 */
function createLimiter({ max, windowMs, message }) {
  const entries = new Map();
  let lastSweep = Date.now();

  const sweep = (now) => {
    if (now - lastSweep < 60_000 && entries.size < 5000) return;
    lastSweep = now;
    for (const [key, e] of entries) if (e.reset <= now) entries.delete(key);
  };
  const get = (key) => {
    const now = Date.now();
    sweep(now);
    const e = entries.get(key);
    return e && e.reset > now ? e : null;
  };

  return {
    /** Compte une tentative, ou la refuse si la limite est atteinte. */
    take(key) {
      const e = get(key);
      if (e && e.count >= max) fail(429, message);
      if (e) e.count++;
      else entries.set(key, { count: 1, reset: Date.now() + windowMs });
    },
    /** Rend une tentative réussie : seules les erreurs comptent. */
    giveBack(key) {
      const e = get(key);
      if (e && --e.count <= 0) entries.delete(key);
    },
    reset(key) {
      entries.delete(key);
    },
  };
}

module.exports = { createLimiter };
