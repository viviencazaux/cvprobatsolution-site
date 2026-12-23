'use strict';

// Connexion à la boîte d'envoi (SMTP).
// Les paramètres viennent de l'onglet « Paramètres » (enregistrés en base) ou, à défaut, du fichier .env.

const nodemailer = require('nodemailer');

const KEYS = ['host', 'port', 'secure', 'user', 'password', 'from'];
const isGmailAddress = (user) => /@(gmail|googlemail)\.com$/i.test(user || '');
const isGmailHost = (host) => /(^|\.)(gmail|googlemail)\.com$/i.test(host || '');

/**
 * Une adresse Gmail n'envoie que par le serveur de Gmail : on corrige un mauvais choix de fournisseur.
 * Les mots de passe d'application s'affichent « abcd efgh ijkl mnop » : on retire les espaces.
 */
function normalizeSettings(s) {
  const out = { ...s };
  if (isGmailAddress(out.user) && !isGmailHost(out.host)) Object.assign(out, { host: 'smtp.gmail.com', port: 465, secure: true });
  if (isGmailHost(out.host) && out.password) out.password = out.password.replace(/\s+/g, '');
  return out;
}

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

function settingsFromDb(db) {
  if (!db) return null;
  const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'smtp_%'").all();
  const s = Object.fromEntries(rows.map((r) => [r.key.slice(5), r.value]));
  if (!s.host) return null;
  return { host: s.host, port: Number(s.port || 587), secure: s.secure === 'true', user: s.user || '', password: s.password || '', from: s.from || '' };
}

/** Sans son mot de passe, une boîte ne sert à rien : aucun message ne part tant qu'il n'est pas saisi. */
const isComplete = (s) => Boolean(s && (!s.user || s.password));

function writeSettings(db, s) {
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  for (const k of KEYS) upsert.run(`smtp_${k}`, String(s[k] ?? ''));
}

/** Fixe l'adresse Gmail qui envoie les messages. Si elle est déjà en place, son mot de passe est gardé ; sinon, il reste à saisir. */
function presetGmail(db, address, env = process.env) {
  if (!isGmailAddress(address)) throw new Error(`« ${address} » n'est pas une adresse Gmail.`);
  const current = settingsFromDb(db) || settingsFromEnv(env);
  if (current?.user.toLowerCase() === address.toLowerCase()) return;
  writeSettings(db, normalizeSettings({ user: address }));
}

/** Nature de l'erreur : 'auth' (identifiants), 'recipient' (adresse refusée), 'network' (serveur injoignable), 'other'. */
function classifyError(err) {
  const msg = String(err?.message || err);
  const code = err?.code;
  if (code === 'EAUTH' || /5\.7\.(8|9)|\b53[45]\b|missing credentials|username and password not accepted/i.test(msg)) return 'auth';
  if (code === 'EENVELOPE' || /5\.1\.[0-9]|user unknown|no such user|recipient.*reject/i.test(msg)) return 'recipient';
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EDNS', 'ECONNRESET', 'ENOTFOUND'].includes(code) || /ENOTFOUND|timeout|ECONNREFUSED|ECONNRESET/i.test(msg)) return 'network';
  return 'other';
}

/** Traduit les erreurs SMTP les plus fréquentes en message compréhensible. */
function explainError(err) {
  const msg = String(err?.message || err);
  const server = String(err?.response || msg).replace(/\s+/g, ' ').slice(0, 160);
  if (/5\.7\.9|application-specific password/i.test(msg)) {
    return `Gmail exige un « mot de passe d'application » : le mot de passe saisi est celui du compte Gmail. Créez un mot de passe d'application (validation en deux étapes obligatoire) et saisissez-le à la place. (Réponse de Gmail : ${server})`;
  }
  if (/missing credentials/i.test(msg)) return "Aucun mot de passe enregistré pour la boîte d'envoi : saisissez-le puis enregistrez.";
  if (/5\.7\.8|username and password not accepted|badcredentials/i.test(msg)) {
    return `Adresse ou mot de passe refusé par le serveur. Pour Gmail : vérifiez l'adresse, et saisissez un mot de passe d'application (16 lettres) récent ; il est supprimé si le mot de passe du compte Google a été changé. (Réponse du serveur : ${server})`;
  }
  const kind = classifyError(err);
  if (kind === 'auth') return `Identifiant ou mot de passe de la boîte d'envoi refusé par le serveur. (Réponse du serveur : ${server})`;
  if (kind === 'recipient') return `Adresse de destination refusée par le serveur : vérifiez qu'elle est bien écrite. (Réponse du serveur : ${server})`;
  if (/wrong version number|ssl routines/i.test(msg)) return 'Problème de sécurité de connexion : utilisez SSL avec le port 465, ou STARTTLS (case SSL décochée) avec le port 587.';
  if (kind === 'network') return "Impossible de joindre le serveur d'envoi. Vérifiez la connexion Internet, le serveur SMTP, le port et le type de sécurité (SSL sur le port 465, STARTTLS sur le port 587).";
  if (/sender|\bfrom\b|\b55[0-4]\b/i.test(msg)) return `Message refusé : l'expéditeur doit en général être l'adresse de la boîte d'envoi elle-même. (Réponse du serveur : ${server})`;
  return server;
}

function createMailer({ env = process.env, db = null, createTransport = nodemailer.createTransport } = {}) {
  let settings = null;
  let source = null;
  let transport = null;

  function load() {
    transport?.close?.();
    const fromDb = settingsFromDb(db);
    settings = fromDb || settingsFromEnv(env);
    source = settings ? (fromDb ? 'app' : 'env') : null;
    if (settings) settings = normalizeSettings(settings);
    transport = isComplete(settings)
      ? createTransport({
          host: settings.host,
          port: settings.port,
          secure: settings.secure,
          auth: settings.user ? { user: settings.user, pass: settings.password } : undefined,
          // Une seule connexion, réutilisée : Gmail bloque les comptes qui se connectent trop souvent.
          pool: true,
          maxConnections: 1,
          maxMessages: 50,
          connectionTimeout: 15_000,
          greetingTimeout: 15_000,
          socketTimeout: 25_000,
        })
      : null;
  }
  load();

  const from = () => {
    if (settings?.from) return settings.from;
    return { name: 'AEROCLIM Congés', address: settings?.user || 'no-reply@localhost' };
  };

  return {
    get enabled() {
      return Boolean(transport);
    },
    get source() {
      return source;
    },
    /** Paramètres sans le mot de passe (pour l'écran de configuration). */
    publicSettings() {
      if (!settings) return null;
      const { password, ...rest } = settings;
      return { ...rest, hasPassword: Boolean(password) };
    },
    /**
     * Le mot de passe enregistré ne sert qu'à la boîte et au serveur pour lesquels il a été saisi : sinon, en changeant
     * seulement le serveur, on pourrait le faire envoyer ailleurs et le récupérer.
     */
    needsPassword(input) {
      const next = normalizeSettings(input);
      return Boolean(!next.password && settings?.password && ['host', 'port', 'secure', 'user'].some((k) => next[k] !== settings[k]));
    },
    /** Enregistre de nouveaux paramètres en base (mot de passe vide = inchangé). */
    saveSettings(input) {
      const current = settingsFromDb(db) || {};
      writeSettings(db, normalizeSettings({ ...current, ...input, password: input.password || settings?.password || '' }));
      load();
    },
    clearSettings() {
      db.prepare("DELETE FROM settings WHERE key LIKE 'smtp_%'").run();
      load();
    },
    /** Envoie un message ; en cas d'échec, l'erreur d'origine est transmise telle quelle (voir explainError). */
    async deliver({ to, subject, text, html, attachments }) {
      if (!transport) throw new Error("L'envoi d'e-mails n'est pas configuré.");
      await transport.sendMail({ from: from(), to, subject, text, html, attachments });
    },
    close() {
      transport?.close?.();
    },
  };
}

module.exports = { createMailer, presetGmail, explainError, classifyError, normalizeSettings };
