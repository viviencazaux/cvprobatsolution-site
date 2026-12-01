'use strict';

const nodemailer = require('nodemailer');

/**
 * Envoi d'e-mails via SMTP.
 * Les paramètres viennent de l'écran « Paramètres e-mail » (enregistrés en base) ou, à défaut, du fichier .env.
 * Sans configuration, les e-mails sont simplement journalisés dans la console.
 */

const KEYS = ['host', 'port', 'secure', 'user', 'password', 'from'];

function settingsFromEnv(env) {
  if (!env.SMTP_HOST) return null;
  return {
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 587),
    secure: String(env.SMTP_SECURE || 'false') === 'true',
    user: env.SMTP_USER || '',
    password: env.SMTP_PASS || '',
    from: env.MAIL_FROM || '',
  };
}

function readDbSettings(db) {
  if (!db) return null;
  const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'smtp_%'").all();
  if (!rows.length) return null;
  const s = Object.fromEntries(rows.map((r) => [r.key.slice(5), r.value]));
  if (!s.host) return null;
  return { host: s.host, port: Number(s.port || 587), secure: s.secure === 'true', user: s.user || '', password: s.password || '', from: s.from || '' };
}

// Traduit les erreurs SMTP les plus fréquentes en message compréhensible.
function explainError(err) {
  const msg = String(err?.message || err);
  const server = String(err?.response || msg).replace(/\s+/g, ' ').slice(0, 160);
  if (/5\.7\.9|application-specific password/i.test(msg)) {
    return `Gmail exige un « mot de passe d'application » : le mot de passe saisi est celui du compte Gmail. Créez un mot de passe d'application (validation en deux étapes obligatoire) et saisissez-le à la place. (Réponse de Gmail : ${server})`;
  }
  if (/missing credentials/i.test(msg)) {
    return 'Aucun mot de passe enregistré pour la boîte d\'envoi : saisissez-le puis enregistrez.';
  }
  if (/5\.7\.8|username and password not accepted|badcredentials/i.test(msg)) {
    return `Adresse ou mot de passe refusé par le serveur. Pour Gmail : vérifiez l'adresse, et saisissez un mot de passe d'application (16 lettres) récent – il est supprimé si le mot de passe du compte Google a été changé. (Réponse du serveur : ${server})`;
  }
  if (err?.code === 'EAUTH' || /auth|535|534|credentials|password|username/i.test(msg)) {
    return "Identifiant ou mot de passe de la boîte d'envoi refusé par le serveur. Vérifiez l'adresse et le mot de passe (pour Gmail, il faut un « mot de passe d'application »).";
  }
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EDNS'].includes(err?.code) || /ENOTFOUND|timeout|ECONNREFUSED/i.test(msg)) {
    return "Impossible de joindre le serveur d'envoi. Vérifiez le serveur SMTP, le port et le type de sécurité (SSL sur le port 465, STARTTLS sur le port 587).";
  }
  if (/wrong version number|ssl|tls/i.test(msg)) {
    return 'Problème de sécurité de connexion : utilisez SSL avec le port 465, ou STARTTLS (case SSL décochée) avec le port 587.';
  }
  if (/sender|from|553|550|554/i.test(msg)) {
    return `Adresse d'expéditeur refusée : l'expéditeur doit en général être l'adresse de la boîte d'envoi elle-même. (${msg})`;
  }
  return msg;
}

function createMailer({ env = process.env, db = null, log = console.log } = {}) {
  let settings = null;
  let transport = null;

  function load() {
    settings = readDbSettings(db) || settingsFromEnv(env);
    // Une adresse Gmail n'envoie que par le serveur de Gmail (corrige un mauvais choix de fournisseur)
    if (settings && /@(gmail|googlemail)\.com$/i.test(settings.user) && !/(^|\.)gmail\.com$/i.test(settings.host)) {
      settings = { ...settings, host: 'smtp.gmail.com', port: 465, secure: true };
    }
    transport = settings
      ? nodemailer.createTransport({
          host: settings.host,
          port: settings.port,
          secure: settings.secure,
          auth: settings.user ? { user: settings.user, pass: settings.password } : undefined,
          connectionTimeout: 15000,
          greetingTimeout: 15000,
          socketTimeout: 20000,
        })
      : null;
  }
  load();

  const fromAddress = () => {
    if (settings?.from) return settings.from;
    return settings?.user ? `AEROCLIM Congés <${settings.user}>` : 'AEROCLIM Congés <no-reply@aeroclim.fr>';
  };

  return {
    get enabled() {
      return Boolean(transport);
    },
    get source() {
      if (!settings) return null;
      return readDbSettings(db) ? 'app' : 'env';
    },
    /** Paramètres sans le mot de passe (pour l'écran de configuration). */
    publicSettings() {
      if (!settings) return null;
      const { password, ...rest } = settings;
      return { ...rest, hasPassword: Boolean(password) };
    },
    /** Enregistre de nouveaux paramètres en base (mot de passe vide = inchangé). */
    saveSettings(input) {
      if (!db) throw new Error('Base de données indisponible.');
      const current = readDbSettings(db) || {};
      const next = { ...current, ...input };
      if (!input.password) next.password = current.password || (settings?.password ?? '');
      const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
      for (const k of KEYS) upsert.run(`smtp_${k}`, String(next[k] ?? ''));
      load();
    },
    clearSettings() {
      if (db) db.prepare("DELETE FROM settings WHERE key LIKE 'smtp_%'").run();
      load();
    },
    async verify() {
      if (!transport) throw Object.assign(new Error("L'envoi d'e-mails n'est pas configuré."), { status: 400 });
      try {
        await transport.verify();
      } catch (err) {
        throw Object.assign(new Error(explainError(err)), { status: 400 });
      }
    },
    async send(to, subject, text, { throwOnError = false } = {}) {
      if (!to) return;
      if (!transport) {
        log(`[mail désactivé] À: ${to} | ${subject}`);
        return;
      }
      try {
        await transport.sendMail({ from: fromAddress(), to, subject, text });
        log(`[mail] envoyé à ${to} : ${subject}`);
      } catch (err) {
        log(`[mail] échec d'envoi à ${to} : ${err.message}`);
        if (throwOnError) throw Object.assign(new Error(explainError(err)), { status: 400 });
      }
    },
  };
}

module.exports = { createMailer, explainError };
