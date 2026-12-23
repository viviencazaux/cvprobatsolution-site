'use strict';

// Administration : saisie mensuelle de paie.

const express = require('express');
const payroll = require('../payroll');
const { fail } = require('../lib/errors');
const { transaction } = require('../db');
const { sendWorkbook } = require('../excel/style');

function adminPayrollRoutes(ctx) {
  const { db, q, notify, audit, fullName } = ctx;
  const router = express.Router();

  router.param('month', (req, _res, next, month) => next(payroll.monthBounds(month) ? undefined : Object.assign(new Error('Mois invalide.'), { status: 400 })));

  router.get('/payroll/:month', (req, res) => res.json(payroll.getMonth(db, req.params.month)));

  // Enregistre une ou plusieurs lignes (la page enregistre chaque ligne modifiée au fil de la saisie)
  router.put('/payroll/:month', (req, res) => {
    const { month } = req.params;
    if (payroll.monthStatus(db, month) === 'closed') fail(409, 'Ce mois est clôturé. Rouvrez-le pour modifier la saisie.');
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : fail(400, 'Aucune saisie reçue.');
    const saved = transaction(db, () => payroll.saveEntries(db, month, entries, req.user.id));
    if (!req.body.partial) {
      audit(req.user.id, 'payroll_saved', { month, count: saved.length });
      return res.json(payroll.getMonth(db, month));
    }
    res.json({ saved });
  });

  router.post('/payroll/:month/close', (req, res) => {
    const { month } = req.params;
    transaction(db, () => {
      // Enregistre les valeurs proposées des lignes jamais modifiées, pour figer le mois
      const missing = payroll.getMonth(db, month).rows.filter((r) => !r.saved).map((r) => ({ ...r.entry, user_id: r.user.id }));
      if (missing.length) payroll.saveEntries(db, month, missing, req.user.id);
      db.prepare(
        `INSERT INTO payroll_months (month, status, closed_by, closed_at) VALUES (?, 'closed', ?, datetime('now'))
         ON CONFLICT (month) DO UPDATE SET status = 'closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at`
      ).run(month, req.user.id);
    });
    audit(req.user.id, 'payroll_closed', { month });
    const data = payroll.getMonth(db, month);
    const by = fullName(req.user);
    for (const a of q.admins.all()) {
      if (a.id === req.user.id) continue;
      notify(a, {
        message: `La saisie de paie de ${data.label} est clôturée par ${by}. Le fichier Excel est prêt à être téléchargé.`,
        link: '#/admin/paie',
        subject: `Paie de ${data.label} : la saisie est prête`,
        mail: {
          title: `La paie de ${data.label} est prête`,
          paragraphs: [`${by} a terminé et clôturé la saisie. Vous pouvez télécharger le fichier Excel et le transmettre pour les fiches de paie.`],
          rows: [['Mois', data.label], ['Salariés', String(data.rows.length)]],
          buttonLabel: 'Ouvrir la saisie de paie',
        },
      });
    }
    res.json(data);
  });

  router.post('/payroll/:month/reopen', (req, res) => {
    const { month } = req.params;
    db.prepare("UPDATE payroll_months SET status = 'draft', closed_by = NULL, closed_at = NULL WHERE month = ?").run(month);
    audit(req.user.id, 'payroll_reopened', { month });
    res.json(payroll.getMonth(db, month));
  });

  router.get('/payroll/:month/export.xlsx', async (req, res) => {
    const { month } = req.params;
    const buffer = await payroll.buildWorkbook(payroll.getMonth(db, month));
    audit(req.user.id, 'payroll_exported', { month });
    sendWorkbook(res, buffer, `paie-aeroclim-${month}.xlsx`);
  });

  return router;
}

module.exports = { adminPayrollRoutes };
