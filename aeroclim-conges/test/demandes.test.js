'use strict';

// Demandes d'absence, valideurs, notifications, planning.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, lastNotification } = require('./helpers');

const CP = { type: 'cp', start_date: '2027-03-01', end_date: '2027-03-05' };

test('parcours complet : demande, validation, compteurs, planning', async () => {
  const app = await startApp();
  try {
    const alice = await app.as('alice.bernard');
    let r = await alice.post('/requests/preview', { ...CP, end_date: '2027-03-06' });
    assert.equal(r.data.days, 6);
    assert.equal(r.data.unit, 'ouvrables');
    r = await alice.post('/requests', { ...CP, comment: 'Vacances' });
    assert.equal(r.status, 201);
    const id = r.data.request.id;

    // Chevauchement refusé ; demi-journées qui se suivent acceptées
    r = await alice.post('/requests', { type: 'maladie', start_date: '2027-03-05', end_date: '2027-03-05' });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /déjà enregistrée : Congés payés du 01\/03\/2027 au 05\/03\/2027/);
    assert.equal((await alice.post('/requests', { type: 'cp', start_date: '2027-05-03', end_date: '2027-05-03', end_period: 'am' })).status, 201);
    assert.equal((await alice.post('/requests', { type: 'cp', start_date: '2027-05-03', end_date: '2027-05-03', start_period: 'pm' })).status, 201);
    // RTT désactivés par défaut, dates impossibles
    assert.equal((await alice.post('/requests', { type: 'rtt', start_date: '2027-04-12', end_date: '2027-04-12' })).status, 400);
    assert.equal((await alice.post('/requests', { type: 'cp', start_date: '0202-04-12', end_date: '0202-04-12' })).status, 400);
    assert.equal((await alice.post('/requests', { type: 'cp', start_date: '2027-04-12', end_date: '2027-04-10' })).status, 400);
    // Pas d'accès à l'administration
    assert.equal((await alice.get('/admin/users')).status, 403);
    assert.equal((await alice.post(`/admin/requests/${id}/decide`, { decision: 'approved' })).status, 403);

    const claire = await app.as('claire.durand');
    r = await claire.get('/admin/requests/pending');
    assert.equal(r.data.length, 3);
    assert.equal(r.data[0].validator_name, 'Claire DURAND');
    assert.equal((await claire.post(`/admin/requests/${id}/decide`, { decision: 'refused' })).status, 400, 'un refus exige un motif');
    assert.equal((await claire.post(`/admin/requests/${id}/decide`, { decision: 'approved' })).status, 200);
    r = await claire.post(`/admin/requests/${id}/decide`, { decision: 'refused', comment: 'x' });
    assert.equal(r.status, 409, 'une demande n’est traitée qu’une fois');

    // Compteurs : uniquement les jours posés, aucun solde
    r = await alice.get('/home?year=2027');
    assert.deepEqual(r.data.counters.byType.cp, { taken: 0, upcoming: 5, pending: 1 });
    assert.equal(r.data.admin, undefined);
    assert.equal(r.data.upcoming.length, 3);

    // Planning : les collègues voient l'absence sans le motif, et pas les demandes en attente
    const karim = await app.as('karim.petit');
    r = await karim.get('/planning?from=2027-03-01&to=2027-05-31');
    assert.equal(r.data.events.length, 1);
    assert.deepEqual(r.data.events[0], { id, user_id: app.id('alice.bernard'), type: 'absence', start_date: '2027-03-01', start_period: 'full', end_date: '2027-03-05', end_period: 'full', status: 'approved', name: 'Alice BERNARD' });
    r = await claire.get('/planning?from=2027-03-01&to=2027-05-31');
    assert.equal(r.data.events.length, 3);
    assert.equal(r.data.events[0].type, 'cp');

    // L'aperçu d'un collègue signale qui est déjà absent
    r = await karim.post('/requests/preview', { type: 'cp', start_date: '2027-03-03', end_date: '2027-03-10' });
    assert.deepEqual(r.data.colleagues.map((c) => c.name), ['Alice BERNARD']);
  } finally {
    app.close();
  }
});

test('un administrateur ne valide pas sa propre demande et n’enregistre pas sa propre absence', async () => {
  const app = await startApp();
  try {
    const claire = await app.as('claire.durand');
    let r = await claire.post('/requests', CP);
    assert.equal(r.status, 201);
    assert.equal(r.data.request.validator_id, app.id('hugo.morel'), 'le second valideur devient prioritaire');
    assert.equal((await claire.post(`/admin/requests/${r.data.request.id}/decide`, { decision: 'approved' })).status, 403);
    r = await claire.post('/admin/requests', { user_id: app.id('claire.durand'), type: 'cp', start_date: '2027-06-07', end_date: '2027-06-08' });
    assert.equal(r.status, 403);
  } finally {
    app.close();
  }
});

test('valideurs au choix ; notifications et e-mails aux deux valideurs et au salarié', async () => {
  const app = await startApp({ config: { appUrl: 'https://conges.example.test' } });
  try {
    app.setEmail('claire.durand', 'claire@example.test');
    app.setEmail('hugo.morel', 'hugo@example.test');
    app.setEmail('nina.roux', 'nina@example.test');
    const nina = await app.as('nina.roux');
    const claire = await app.as('claire.durand');
    const hugo = await app.as('hugo.morel');
    let r = await nina.get('/validators');
    assert.deepEqual([r.data.defaultPrimary, r.data.defaultBackup], [app.id('claire.durand'), app.id('hugo.morel')]);
    assert.equal(r.data.validators.length, 3);

    const same = { ...CP, validator_id: app.id('claire.durand'), backup_validator_id: app.id('claire.durand') };
    assert.equal((await nina.post('/requests', same)).status, 400, 'deux fois la même personne');
    assert.equal((await nina.post('/requests', { ...CP, validator_id: app.id('karim.petit') })).status, 400, 'un salarié ne valide pas');

    r = await nina.post('/requests', { ...CP, comment: '<b>Mariage</b> de ma sœur', validator_id: app.id('claire.durand'), backup_validator_id: app.id('hugo.morel') });
    assert.equal(r.status, 201);
    const id = r.data.request.id;
    assert.match((await claire.get('/notifications')).data[0].message, /À valider en priorité par vous/);
    assert.match((await hugo.get('/notifications')).data[0].message, /vous êtes second valideur/);
    assert.match((await nina.get('/notifications')).data[0].message, /bien été envoyée.*Claire DURAND.*Hugo MOREL/);
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => m.to).sort(), ['claire@example.test', 'hugo@example.test', 'nina@example.test']);
    const toClaire = app.mailer.sent.find((m) => m.to === 'claire@example.test');
    assert.equal(toClaire.subject, 'À valider : congés de Nina ROUX');
    assert.match(toClaire.text, /Répondre à la demande : https:\/\/conges\.example\.test\/#\/admin\/demandes/);
    assert.match(toClaire.html, /&lt;b&gt;Mariage&lt;\/b&gt;/, 'le commentaire ne peut pas injecter de HTML');
    assert.ok(toClaire.html.includes('cid:logo-aeroclim'));
    assert.match(toClaire.text, /5 jours \(jours ouvrables\)/);

    // Le second valideur répond : le salarié et le premier valideur sont prévenus
    app.mailer.sent.length = 0;
    assert.equal((await hugo.post(`/admin/requests/${id}/decide`, { decision: 'approved', comment: 'Bon voyage' })).status, 200);
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => m.to).sort(), ['claire@example.test', 'nina@example.test']);
    assert.match(app.mailer.sent.find((m) => m.to === 'nina@example.test').text, /Bon voyage/);
    r = await nina.get('/requests/mine');
    assert.equal(r.data[0].decided_by_name, 'Hugo MOREL');
    assert.equal(r.data[0].validator_name, 'Claire DURAND');

    // Annulation par le salarié : les deux valideurs sont prévenus
    app.mailer.sent.length = 0;
    assert.equal((await nina.post(`/requests/${id}/cancel`)).status, 200);
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => m.to).sort(), ['claire@example.test', 'hugo@example.test', 'nina@example.test']);
    assert.equal((await nina.post(`/requests/${id}/cancel`)).status, 400);
    assert.equal((await hugo.post(`/requests/${id}/cancel`)).status, 404, 'on n’annule que ses propres demandes');
  } finally {
    app.close();
  }
});

test('notifications : lecture une par une ou toutes, chacun les siennes', async () => {
  const app = await startApp();
  try {
    const alice = await app.as('alice.bernard');
    await alice.post('/requests', CP);
    const claire = await app.as('claire.durand');
    let s = (await claire.get('/session')).data;
    assert.equal(s.unread, 1);
    assert.equal(s.pendingToReview, 1);
    const [n] = (await claire.get('/notifications')).data;
    await alice.post(`/notifications/${n.id}/read`);
    assert.equal((await claire.get('/session')).data.unread, 1, 'une autre personne ne peut pas la marquer comme lue');
    await claire.post(`/notifications/${n.id}/read`);
    s = (await claire.get('/session')).data;
    assert.equal(s.unread, 0);
    await alice.post('/notifications/read-all');
    assert.equal((await alice.get('/session')).data.unread, 0);
  } finally {
    app.close();
  }
});

test('absence saisie pour plusieurs personnes (fermeture), puis annulée en une fois', async () => {
  const app = await startApp();
  try {
    app.setEmail('karim.petit', 'karim@example.test');
    const alice = await app.as('alice.bernard');
    await alice.post('/requests', { type: 'cp', start_date: '2027-08-09', end_date: '2027-08-14' });
    const claire = await app.as('claire.durand');
    const ids = ['alice.bernard', 'karim.petit', 'nina.roux', 'claire.durand'].map(app.id);
    let r = await claire.post('/admin/requests', { user_ids: ids, type: 'cp', start_date: '2027-08-02', end_date: '2027-08-21', comment: 'Fermeture annuelle' });
    assert.equal(r.status, 201);
    assert.deepEqual(r.data.created.map((c) => [c.name, c.status, c.days]), [['Karim PETIT', 'approved', 18], ['Nina ROUX', 'approved', 18]]);
    assert.deepEqual(r.data.skipped.map((s) => s.name), ['Alice BERNARD']);
    // Personne ne valide sa propre absence : celle de l'administratrice part chez l'autre administrateur
    assert.equal(r.data.own.status, 'pending');
    assert.equal(r.data.own.validator, 'Hugo MOREL');
    assert.match(lastNotification(app, 'hugo.morel'), /Claire DURAND demande.*À valider en priorité par vous/);
    await app.queue.idle();
    assert.deepEqual(app.mailer.sent.map((m) => m.to), ['karim@example.test']);
    r = await claire.post(`/admin/batches/${r.data.batchId}/cancel`);
    assert.equal(r.data.cancelled, 3);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'approved' OR user_id = ? AND status = 'pending'").get(app.id('claire.durand')).n, 0);
    assert.match(lastNotification(app, 'hugo.morel'), /Claire DURAND a annulé sa demande/);
    assert.equal((await claire.post('/admin/batches/inconnu/cancel')).status, 404);
    // Une seule personne déjà absente : message clair
    r = await claire.post('/admin/requests', { user_id: app.id('alice.bernard'), type: 'maladie', start_date: '2027-08-10', end_date: '2027-08-10' });
    assert.equal(r.status, 409);
  } finally {
    app.close();
  }
});

test('une personne retirée du planning n’y apparaît plus, ni dans la paie', async () => {
  const app = await startApp();
  try {
    const claire = await app.as('claire.durand');
    await claire.put(`/admin/users/${app.id('hugo.morel')}`, { on_planning: false });
    let r = await claire.get('/planning?from=2027-03-01&to=2027-03-31');
    assert.ok(!r.data.users.some((u) => u.id === app.id('hugo.morel')));
    r = await claire.get('/admin/payroll/2027-03');
    assert.ok(!r.data.rows.some((x) => x.user.id === app.id('hugo.morel')));
    // Elle garde ses droits d'administrateur
    assert.ok((await claire.get('/validators')).data.validators.some((v) => v.id === app.id('hugo.morel')));
  } finally {
    app.close();
  }
});
