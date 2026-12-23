'use strict';

// Administration : saisie mensuelle de paie.

const express = require('express');
const payroll = require('../payroll');
const { fail } = require('../lib/errors');
const { transaction } = require('../db');
const { sendWorkbook } = require('../excel/style');

function adminPayrollRoutes(ctx) {
  const { db, notify, audit, validatorsFor, fullName } = ctx;
  const router = express.Router();

  router.param('month', (req, _res, next, month) => next(payroll.monthBounds(month) ? undefined : Object.assign(new Error('Mois invalide.'), { status: 400 })));

  router.get('/payroll/:month', (req, res) => res.json(payroll.getMonth(db, req.params.month)));

  // Enregistre les cases modifiées, au fil de la saisie, et renvoie les lignes complètes (un collègue a pu y toucher aussi)
  router.put('/payroll/:month', (req, res) => {
    const { month } = req.params;
    if (payroll.monthStatus(db, month) === 'closed') fail(409, 'Ce mois vient d’être clôturé. Rechargez la page ; pour modifier la saisie, rouvrez-le.');
    const entries = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 1000) : fail(400, 'Aucune saisie reçue.');
    res.json({ entries: transaction(db, () => payroll.saveEntries(db, month, entries, req.user.id)) });
  });

  router.post('/payroll/:month/close', (req, res) => {
    const { month } = req.params;
    if (payroll.monthStatus(db, month) === 'closed') fail(409, 'Ce mois est déjà clôturé. Rechargez la page.');
    transaction(db, () => payroll.closeMonth(db, month, req.user.id));
    audit(req.user.id, 'payroll_closed', { month });
    const data = payroll.getMonth(db, month);
    const by = fullName(req.user);
    // Un administrateur qui ne valide pas les congés ne suit pas non plus la paie : il y a accès, mais n'est pas sollicité
    for (const a of validatorsFor(req.user)) {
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
    payroll.reopenMonth(db, month);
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
