'use strict';

// Assemblage de l'application web : sécurité, routes de l'API, fichiers de l'interface.

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const { HttpError } = require('./lib/errors');
const { createContext } = require('./context');
const { createSessions, requireAuth, requireActivated, requireAdmin } = require('./session');
const { createMailQueue } = require('./mail/queue');
const { authRoutes } = require('./routes/auth');
const { meRoutes } = require('./routes/me');
const { requestRoutes } = require('./routes/requests');
const { adminRequestRoutes } = require('./routes/admin-requests');
const { adminUserRoutes } = require('./routes/admin-users');
const { adminPayrollRoutes } = require('./routes/admin-payroll');
const { adminSettingsRoutes } = require('./routes/admin-settings');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp({ db, mailer = null, queue = null, config = {}, log = console.log }) {
  const mailQueue = queue || createMailQueue({ db, mailer, log: () => {} });
  const ctx = createContext({ db, mailer, queue: mailQueue, config, log });
  const sessions = createSessions(ctx);

  const app = express();
  app.disable('x-powered-by');
  // Derrière Caddy, l'adresse du visiteur et le HTTPS sont transmis par en-têtes : on ne les croit que venant du réseau local.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          styleSrcAttr: ["'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null, // l'application doit aussi fonctionner en HTTP sur un poste local
        },
      },
      crossOriginOpenerPolicy: false, // ignoré (et signalé en erreur) par les navigateurs en HTTP
      originAgentCluster: false,
    })
  );
  app.get('/health', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true, version: config.version });
  });

  // ---------- API ----------
  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Toute modification doit venir de l'application elle-même : un autre site ne peut pas ajouter cet en-tête.
  api.use((req, _res, next) => {
    const safe = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    next(safe || req.get('X-Requested-With') === 'aeroclim' ? undefined : new HttpError(403, 'Requête refusée.'));
  });
  api.use(express.json({ limit: '1mb' }));
  api.use(sessions.middleware);
  api.use(authRoutes(ctx, sessions));
  api.use(meRoutes(ctx, sessions));
  api.use('/admin', requireAuth, requireActivated, requireAdmin, adminRequestRoutes(ctx), adminUserRoutes(ctx, sessions), adminPayrollRoutes(ctx), adminSettingsRoutes(ctx));
  api.use(requestRoutes(ctx));
  api.use((_req, _res, next) => next(new HttpError(404, 'Ressource introuvable.')));
  app.use('/api', api);

  // ---------- Interface ----------
  app.use(
    express.static(PUBLIC_DIR, {
      setHeaders: (res, file) => {
        // Pages, scripts et styles : toujours vérifiés auprès du serveur, pour qu'une mise à jour soit visible tout de suite.
        const fresh = /\.(html|js|css|webmanifest)$/.test(file);
        res.setHeader('Cache-Control', fresh ? 'no-cache' : 'public, max-age=604800');
      },
    })
  );
  app.use((_req, res) => res.status(404).type('text/plain').send('Page introuvable.'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Requête invalide.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Trop de données envoyées en une fois.' });
    if (err instanceof HttpError || (err.status >= 400 && err.status < 500)) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Une erreur est survenue sur le serveur. Réessayez ; si le problème continue, contactez un administrateur.' });
  });

  app.locals.ctx = ctx;
  return app;
}

module.exports = { createApp };
