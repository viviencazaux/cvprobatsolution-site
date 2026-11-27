'use strict';

const nodemailer = require('nodemailer');

/**
 * Envoi d'e-mails via SMTP (configuré par variables d'environnement).
 * Sans configuration SMTP, les e-mails sont simplement journalisés dans la console.
 */
function createMailer(env = process.env, log = console.log) {
  const from = env.MAIL_FROM || 'AEROCLIM Congés <no-reply@aeroclim.fr>';
  let transport = null;
  if (env.SMTP_HOST) {
    transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: String(env.SMTP_SECURE || 'false') === 'true',
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
  }

  return {
    enabled: Boolean(transport),
    async send(to, subject, text, { throwOnError = false } = {}) {
      if (!to) return;
      if (!transport) {
        log(`[mail désactivé] À: ${to} | ${subject}`);
        return;
      }
      try {
        await transport.sendMail({ from, to, subject, text });
        log(`[mail] envoyé à ${to} : ${subject}`);
      } catch (err) {
        log(`[mail] échec d'envoi à ${to} : ${err.message}`);
        if (throwOnError) {
          const e = new Error(`Échec de l'envoi : ${err.message}`);
          e.status = 400;
          throw e;
        }
      }
    },
  };
}

module.exports = { createMailer };
