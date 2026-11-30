'use strict';
/** Back-office : « Reposer la question » marketing, réservé aux comptes de test. Demande TEST_DATABASE_URL. */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const DB = process.env.TEST_DATABASE_URL;
if (DB) { process.env.DATABASE_URL = DB; process.env.DATABASE_SSL = 'false'; }
process.env.ADMIN_TOKEN = 'admintest-0123456789abcdef';
const skip = !DB && 'TEST_DATABASE_URL non défini';

const db = require('../src/db');
const clients = require('../src/clients');

let base; let server; let testClient; let realClient;
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer admintest-0123456789abcdef' };
test.before(async () => {
  if (skip) return;
  if (!/test/i.test(DB)) throw new Error('TEST_DATABASE_URL doit désigner une base de test');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const app = express();
  app.use(require('../src/admin/session').attach);
  app.use('/api', require('../src/routes-admin-clients'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  testClient = await clients.create({ name: 'Client test OpenStudio', email: 't@openmedias.test' });
  realClient = await clients.create({ name: 'Ecoval Industrie', email: 'c@ecoval.test' });
  for (const c of [testClient, realClient]) await clients.update(c.id, { marketingOptin: false, marketingOptinSource: 'Espace client' });
  process.env.OPUSCLIP_LIVE_CLIENTS = String(testClient.id); // liste relue à chaque appel
});
test.after(async () => { if (skip) return; server.close(); await db.pool.end(); });

test('reposer la question : compte test seulement', { skip }, async () => {
  const ok = await fetch(`${base}/admin/clients/${testClient.id}/marketing/reset`, { method: 'POST', headers: H });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.client.marketing.optin, null);
  assert.equal(body.client.testAccount, true);
  const no = await fetch(`${base}/admin/clients/${realClient.id}/marketing/reset`, { method: 'POST', headers: H });
  assert.equal(no.status, 403);
  assert.equal((await clients.get(realClient.id)).marketing_optin, false);
});
