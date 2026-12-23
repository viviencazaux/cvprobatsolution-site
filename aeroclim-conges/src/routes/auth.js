'use strict';

// Connexion, première connexion, mot de passe oublié.

const express = require('express');
const { setTimeout: sleep } = require('node:timers/promises');
const passwords = require('../lib/passwords');
const { createLimiter } = require('../lib/rate-limit');
const { fail } = require('../lib/errors');
const { isEmail, readText } = require('../lib/text');
const { transaction } = require('../db');
const { publicUser } = require('../context');
const { renderMail } = require('../mail/templates');

const MINUTE = 60_000;
const LINK_TTL = { reset: 60 * MINUTE, activate: 48 * 60 * MINUTE };
// Durée minimale d'un refus de connexion : le temps de réponse ne révèle pas si le compte existe.
const REFUSAL_MS = 600;
const LINK_DEAD = "Ce lien n'est plus valable : il a déjà servi ou il a expiré. Demandez-en un nouveau.";

/**
 * Adresse de l'application à mettre dans les liens envoyés par e-mail.
 * Sans adresse configurée, on n'accepte celle de la requête que pour un usage local : l'en-tête « Host » peut être
 * falsifié pour détourner les liens de mot de passe vers un autre site.
 */
function linkBase(ctx, req) {
  const configured = ctx.appUrl();
  if (configured) return configured;
  const host = String(req.get('host') || '');
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const isLocal =
    /^(localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(name) || /^[a-z0-9-]+$/i.test(name);
  if (!isLocal) fail(503, "L'adresse de l'application n'est pas configurée : un administrateur doit la renseigner dans l'onglet Paramètres.");
  return `${req.protocol}://${host}`;
}

/** Envoie le lien de première connexion (« activate ») ou de réinitialisation (« reset »). */
function sendPasswordLink(ctx, user, purpose, base) {
  const { db } = ctx;
  const token = passwords.randomToken();
  db.prepare('DELETE FROM password_tokens WHERE expires_at < ? OR (user_id = ? AND purpose = ?)').run(Date.now(), user.id, purpose);
  db.prepare('INSERT INTO password_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)').run(
    passwords.sha256(token), user.id, purpose, Date.now() + LINK_TTL[purpose]
  );
  const url = `${base}/#/mot-de-passe?token=${token}`;
  const activate = purpose === 'activate';
  const { text, html } = renderMail(
    activate
      ? {
          title: 'Créez votre mot de passe',
          firstName: user.first_name,
          paragraphs: [
            "Votre accès à l'application de gestion des congés AEROCLIM est prêt : vous pourrez y poser vos congés et suivre vos demandes.",
            'Pour confirmer votre adresse e-mail et créer votre mot de passe, utilisez ce lien :',
          ],
          button: { label: 'Créer mon mot de passe', url },
          rows: [['Votre identifiant', user.username]],
          notes: [
            "Ce lien est valable 48 heures et ne sert qu'une fois. Vous pourrez ensuite vous connecter avec votre identifiant ou votre adresse e-mail.",
            "Si vous n'attendiez pas ce message, vous pouvez l'ignorer.",
          ],
        }
      : {
          title: 'Choisissez un nouveau mot de passe',
          firstName: user.first_name,
          paragraphs: ["Vous avez demandé à changer le mot de passe de votre compte dans l'application de gestion des congés AEROCLIM."],
          button: { label: 'Choisir un nouveau mot de passe', url },
          rows: [['Votre identifiant', user.username]],
          notes: [
            "Ce lien est valable 1 heure et ne sert qu'une fois.",
            "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable.",
          ],
        }
  );
  ctx.queue.enqueue({
    userId: user.id,
    to: user.email,
    subject: activate ? 'Créez votre mot de passe – AEROCLIM Congés' : 'Nouveau mot de passe – AEROCLIM Congés',
    text,
    html,
    kind: purpose,
    ttl: LINK_TTL[purpose],
  });
  ctx.audit(user.id, activate ? 'activation_link_sent' : 'reset_link_sent');
}

function authRoutes(ctx, sessions) {
  const { db, q } = ctx;
  const router = express.Router();
  const tooMany = 'Trop de tentatives. Réessayez dans 15 minutes.';
  // Erreurs admises en 15 minutes. Par personne et par adresse Internet : 8. Par compte : 30 (attaque depuis plusieurs adresses).
  // Par adresse Internet : 200, car toute l'entreprise partage la même, y compris le jour où chacun se connecte pour la première fois.
  const perClient = createLimiter({ max: 8, windowMs: 15 * MINUTE, message: tooMany });
  const perAccount = createLimiter({ max: 30, windowMs: 15 * MINUTE, message: `${tooMany.slice(0, -1)}, ou passez par « Mot de passe oublié ».` });
  const perAddress = createLimiter({ max: 200, windowMs: 15 * MINUTE, message: tooMany });
  const linksPerAddress = createLimiter({ max: 150, windowMs: 15 * MINUTE, message: 'Trop de demandes. Réessayez dans 15 minutes.' });
  const linksPerLogin = createLimiter({ max: 4, windowMs: 15 * MINUTE, message: 'Un lien vient déjà d’être demandé plusieurs fois. Réessayez dans 15 minutes.' });

  /** Compte correspondant à un identifiant (prenom.nom) ou à une adresse e-mail. */
  function findAccount(login) {
    const user = q.userByUsername.get(login);
    if (user || !login.includes('@')) return user;
    const matches = q.usersByEmail.all(login);
    return matches.length === 1 ? matches[0] : null;
  }

  router.post('/login', async (req, res) => {
    const started = Date.now();
    const login = readText(req.body?.username, 200).toLowerCase();
    const password = String(req.body?.password || '').slice(0, 200);
    const client = `${req.ip}|${login}`;
    perClient.take(client);
    perAccount.take(login);
    perAddress.take(req.ip);
    const user = findAccount(login);
    const ok = user?.active ? await passwords.verify(password, user.password_hash) : await passwords.verifyDummy(password);
    if (!ok) {
      await sleep(Math.max(0, started + (ctx.config.refusalMs ?? REFUSAL_MS) - Date.now()));
      fail(401, 'Identifiant ou mot de passe incorrect.');
    }
    perClient.reset(client);
    perAccount.giveBack(login);
    perAddress.giveBack(req.ip);
    sessions.open(req, res, user.id, { remember: Boolean(req.body?.remember) });
    // Un mot de passe choisi avec d'anciennes règles reste valable, mais l'accueil conseille d'en changer
    const weak = !user.must_change_password && passwords.isWeak(password, user) ? 1 : 0;
    db.prepare("UPDATE users SET last_login_at = datetime('now'), weak_password = ? WHERE id = ?").run(weak, user.id);
    ctx.audit(user.id, 'login');
    res.json({ user: publicUser(q.userById.get(user.id)) });
  });

  router.post('/logout', (req, res) => {
    sessions.close(req, res);
    res.json({ ok: true });
  });

  router.post('/password/request', (req, res) => {
    const purpose = req.body?.purpose === 'activate' ? 'activate' : 'reset';
    const login = readText(req.body?.login, 201).toLowerCase();
    if (!login) fail(400, purpose === 'activate' ? 'Indiquez votre adresse e-mail.' : 'Indiquez votre adresse e-mail ou votre identifiant.');
    if (purpose === 'activate' && !isEmail(login)) fail(400, 'Adresse e-mail invalide.');
    if (!ctx.mailer?.enabled) fail(503, "L'envoi d'e-mails n'est pas encore configuré. Contactez l'administration AEROCLIM.");
    linksPerLogin.take(login);
    linksPerAddress.take(req.ip);
    const base = linkBase(ctx, req);
    let users = [];
    if (login.includes('@')) users = q.usersByEmail.all(login);
    else if (purpose === 'reset') users = [q.userByUsername.get(login)].filter((u) => u?.active && u.email);
    for (const user of users) sendPasswordLink(ctx, user, purpose, base);
    // Réponse identique que l'adresse soit connue ou non : on ne révèle pas qui a un compte.
    res.json({ ok: true });
  });

  function validToken(token) {
    const row = token ? db.prepare('SELECT * FROM password_tokens WHERE token_hash = ? AND used_at IS NULL').get(passwords.sha256(token)) : null;
    const user = row && row.expires_at > Date.now() ? q.userById.get(row.user_id) : null;
    if (!user?.active) fail(400, LINK_DEAD);
    return { row, user };
  }

  router.post('/password/check', (req, res) => {
    const { row, user } = validToken(req.body?.token);
    res.json({ purpose: row.purpose, first_name: user.first_name, username: user.username });
  });

  router.post('/password/reset', async (req, res) => {
    const { row, user } = validToken(req.body?.token);
    const password = String(req.body?.password || '');
    passwords.checkRules(password, user);
    const hash = await passwords.hash(password);
    transaction(db, () => {
      // Pendant le calcul, le lien a pu servir ailleurs ou être annulé : il ne marche qu'une fois
      if (!db.prepare('DELETE FROM password_tokens WHERE token_hash = ?').run(row.token_hash).changes) fail(400, LINK_DEAD);
      db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, weak_password = 0, last_login_at = datetime('now') WHERE id = ?").run(hash, user.id);
      ctx.revokeLinks(user.id);
      sessions.closeAll(user.id);
    });
    ctx.audit(user.id, row.purpose === 'activate' ? 'account_activated' : 'password_reset_by_link');
    sessions.open(req, res, user.id, { remember: Boolean(req.body?.remember) });
    res.json({ user: publicUser(q.userById.get(user.id)) });
  });

  return router;
}

module.exports = { authRoutes, sendPasswordLink, linkBase };
