'use strict';

const { fail } = require('./errors');

/**
 * Compteur de tentatives en mémoire : au plus `max` par clé pendant `windowMs`.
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
    /** Refuse la requête si la limite est atteinte. */
    check(key) {
      if ((get(key)?.count || 0) >= max) fail(429, message);
    },
    /** Compte une tentative. */
    hit(key) {
      const e = get(key);
      if (e) e.count++;
      else entries.set(key, { count: 1, reset: Date.now() + windowMs });
    },
    reset(key) {
      entries.delete(key);
    },
  };
}

module.exports = { createLimiter };
