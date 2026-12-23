'use strict';

// Sessions de connexion. Le navigateur garde un jeton aléatoire ; la base n'en garde que l'empreinte :
// une copie de la base ne permet donc pas de se connecter à la place de quelqu'un.

const { HttpError } = require('./lib/errors');
const { sha256, randomToken } = require('./lib/passwords');

const COOKIE = 'aeroclim_session';
const HOUR = 60 * 60 * 1000;
const TTL_DEFAULT = 12 * HOUR;
const TTL_REMEMBER = 30 * 24 * HOUR;

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function createSessions({ db, q, config }) {
  const sql = {
    insert: db.prepare('INSERT INTO sessions (token, user_id, expires_at, ttl) VALUES (?, ?, ?, ?)'),
    get: db.prepare('SELECT * FROM sessions WHERE token = ?'),
    extend: db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?'),
    remove: db.prepare('DELETE FROM sessions WHERE token = ?'),
    removeExpired: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
    removeAll: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    removeOthers: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?'),
    countOthers: db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND token != ? AND expires_at > ?'),
  };

  // « secure » : le navigateur n'envoie le cookie qu'en HTTPS. Activé d'office dès que l'application est servie en HTTPS.
  const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'lax', secure: Boolean(config.secureCookies || req.secure), path: '/' });

  return {
    open(req, res, userId, { remember = false } = {}) {
      const token = randomToken();
      const ttl = remember ? TTL_REMEMBER : TTL_DEFAULT;
      sql.removeExpired.run(Date.now());
      sql.insert.run(sha256(token), userId, Date.now() + ttl, ttl);
      res.cookie(COOKIE, token, { ...cookieOptions(req), maxAge: ttl });
    },
    close(req, res) {
      if (req.sessionHash) sql.remove.run(req.sessionHash);
      res.clearCookie(COOKIE, cookieOptions(req));
    },
    closeAll: (userId) => sql.removeAll.run(userId),
    closeOthers: (req) => Number(sql.removeOthers.run(req.user.id, req.sessionHash).changes),
    countOthers: (req) => sql.countOthers.get(req.user.id, req.sessionHash, Date.now()).n,

    /** Reconnaît la personne connectée et prolonge sa session tant qu'elle utilise l'application. */
    middleware(req, res, next) {
      const token = readCookie(req, COOKIE);
      if (!token) return next();
      const hash = sha256(token);
      const session = sql.get.get(hash);
      if (!session) return next();
      if (session.expires_at <= Date.now()) {
        sql.remove.run(hash);
        return next();
      }
      const user = q.userById.get(session.user_id);
      if (user?.active) {
        req.user = user;
        req.sessionHash = hash;
        const ttl = session.ttl || TTL_DEFAULT;
        if (session.expires_at - Date.now() < ttl * 0.9) {
          sql.extend.run(Date.now() + ttl, hash);
          res.cookie(COOKIE, token, { ...cookieOptions(req), maxAge: ttl });
        }
      }
      next();
    },
  };
}

const requireAuth = (req, _res, next) => next(req.user ? undefined : new HttpError(401, 'Veuillez vous connecter.'));

// Tant que le mot de passe provisoire n'a pas été remplacé, l'application reste fermée.
const requireActivated = (req, _res, next) =>
  next(req.user.must_change_password ? new HttpError(403, 'Vous devez d’abord choisir votre mot de passe.') : undefined);

const requireAdmin = (req, _res, next) =>
  next(req.user.role === 'admin' ? undefined : new HttpError(403, 'Accès réservé aux administrateurs.'));

module.exports = { createSessions, requireAuth, requireActivated, requireAdmin, COOKIE };
