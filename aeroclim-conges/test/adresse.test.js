'use strict';

// Adresse publique : provisoire tant que le nom de domaine n'est pas relié, puis définitive.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, lastNotification, PASSWORD } = require('./helpers');
const { createPublicAddress } = require('../src/public-address');

const FINAL = 'https://conges.example.test';
const PROVISIONAL = 'https://203.0.113.10';
const config = { appUrl: FINAL, provisionalUrl: PROVISIONAL };
const memory = (initial = {}) => {
  const values = { ...initial };
  return { get: (k) => values[k] || '', set: (k, v) => (values[k] = String(v)), values };
};

test('les liens utilisent l’adresse provisoire, puis la définitive dès qu’elle répond', async () => {
  const settings = memory();
  let answers = false;
  const asked = [];
  const ready = [];
  const address = createPublicAddress({ settings, config, fetchHealth: async (url) => (asked.push(url), answers), onReady: (url) => ready.push(url) });
  assert.equal(address.current(), PROVISIONAL);
  assert.deepEqual(address.describe(), { fixed: true, waiting: true, final: FINAL, provisional: PROVISIONAL });
  assert.equal(address.betterThan(PROVISIONAL), null, 'rien à proposer tant que la définitive ne répond pas');
  assert.equal(await address.check(), false);
  assert.equal(address.current(), PROVISIONAL);
  answers = true;
  assert.equal(await address.check(), true);
  assert.equal(address.current(), FINAL);
  assert.equal(address.betterThan(PROVISIONAL), FINAL);
  assert.equal(address.betterThan(FINAL), null);
  assert.equal(address.betterThan('http://localhost:3000'), null);
  assert.deepEqual(asked, [`${FINAL}/health`, `${FINAL}/health`]);
  await address.check();
  assert.deepEqual(ready, [FINAL], 'annoncée une seule fois');
  // Une panne passagère après coup ne fait pas revenir en arrière, même après un redémarrage
  assert.equal(createPublicAddress({ settings, config, fetchHealth: async () => false }).current(), FINAL);
  // Un autre domaine choisi plus tard attend à son tour sa première réponse
  assert.equal(createPublicAddress({ settings, config: { ...config, appUrl: 'https://autre.example.test' } }).current(), PROVISIONAL);
});

test('adresse vérifiée toute seule, à intervalles réguliers', async () => {
  const settings = memory();
  let tries = 0;
  const address = createPublicAddress({ settings, config, fetchHealth: async () => ++tries >= 3, everyMs: 15 });
  address.start();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(address.current(), FINAL);
  assert.equal(tries, 3, 'les contrôles s’arrêtent une fois l’adresse en service');
  address.stop();
});

test('sans adresse fixée à l’installation, celle des paramètres sert', () => {
  const address = createPublicAddress({ settings: memory({ app_url: 'https://saisie.example.test/' }), config: {} });
  assert.equal(address.current(), 'https://saisie.example.test');
  assert.deepEqual(address.describe(), { fixed: false, waiting: false, final: '', provisional: '' });
  // Domaine seul, sans adresse provisoire : utilisé tout de suite
  assert.equal(createPublicAddress({ settings: memory(), config: { appUrl: FINAL } }).current(), FINAL);
});

test('un administrateur connecté par l’adresse définitive la met en service ; les autres sont prévenus', async () => {
  const app = await startApp({ config });
  try {
    app.setEmail('hugo.morel', 'hugo@example.test');
    app.setEmail('nina.roux', 'nina@example.test');
    // Une requête arrivée par le domaine, comme derrière le serveur HTTPS
    const via = async (username, origin) => {
      const { protocol, host } = new URL(origin);
      const headers = { 'X-Forwarded-Proto': protocol.slice(0, -1), 'X-Forwarded-Host': host, 'X-Forwarded-For': '198.51.100.7' };
      const c = client(app.base, headers);
      if (username) {
        await app.as(username);
        assert.equal((await c.post('/login', { username, password: PASSWORD })).status, 200);
      }
      return c;
    };
    // Lien envoyé avant la bascule : adresse provisoire
    await app.client().post('/password/request', { purpose: 'reset', login: 'nina.roux' });
    await app.queue.idle();
    assert.match(app.mailer.sent[0].text, /https:\/\/203\.0\.113\.10\/#\/mot-de-passe\?token=/);

    // Un visiteur ou un salarié ne suffit pas : l'en-tête peut être inventé
    await (await via(null, FINAL)).get('/session');
    await (await via('nina.roux', FINAL)).get('/session');
    assert.equal(app.ctx.appUrl(), PROVISIONAL);
    let r = await (await via('claire.durand', PROVISIONAL)).get('/session');
    assert.equal(r.data.moveTo, null);

    const claire = await via('claire.durand', FINAL);
    await claire.get('/session');
    assert.equal(app.ctx.appUrl(), FINAL);
    assert.match(lastNotification(app, 'hugo.morel'), /adresse définitive : https:\/\/conges\.example\.test/);
    r = await (await via('nina.roux', PROVISIONAL)).get('/session');
    assert.equal(r.data.moveTo, FINAL, 'proposée à ceux qui utilisent encore la provisoire');
    r = await (await via(null, PROVISIONAL)).get('/session');
    assert.equal(r.data.moveTo, FINAL, 'même avant la connexion');
    assert.equal((await claire.get('/session')).data.moveTo, null);

    // L'adresse ne se change pas depuis les paramètres
    r = await claire.get('/admin/status');
    assert.deepEqual(r.data.address, { fixed: true, waiting: false, final: FINAL, provisional: PROVISIONAL });
    assert.equal((await claire.put('/admin/settings', { appUrl: 'https://faux.example.test' })).status, 400);
    assert.deepEqual((await claire.post('/admin/address/check')).data.ready, true);
    app.mailer.sent.length = 0;
    await app.client().post('/password/request', { purpose: 'reset', login: 'nina.roux' });
    await app.queue.idle();
    assert.match(app.mailer.sent.at(-1).text, /https:\/\/conges\.example\.test\/#\/mot-de-passe\?token=/);
  } finally {
    app.close();
  }
});
