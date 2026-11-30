'use strict';
/** Fenêtre des offres : montrée une seule fois (première connexion), même sans réponse. Demande TEST_DATABASE_URL. */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const DB = process.env.TEST_DATABASE_URL;
if (DB) { process.env.DATABASE_URL = DB; process.env.DATABASE_SSL = 'false'; }
process.env.FRONTEND_ORIGIN = 'https://site.example';
const skip = !DB && 'TEST_DATABASE_URL non défini';

const db = require('../src/db');
require('../src/worker').nudge = () => {};
const clients = require('../src/clients');

let base; let server; let headers; let client;
test.before(async () => {
  if (skip) return;
  if (!/test/i.test(DB)) throw new Error('TEST_DATABASE_URL doit désigner une base de test');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const app = express();
  app.use('/api', require('../src/routes'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  client = await clients.create({ name: 'Ecoval Industrie', company: 'Ecoval Industrie', email: 'c@ecoval.test' });
  headers = { 'Content-Type': 'application/json', 'x-client-id': client.id, 'x-client-token': await clients.openSession(client.id, 'test') };
});
test.after(async () => { if (skip) return; server.close(); await db.pool.end(); });

const me = async () => (await (await fetch(base + '/me', { headers })).json()).client;

test('fenêtre des offres : une seule fois, même fermée sans réponse', { skip }, async () => {
  let c = await me();
  assert.equal(c.marketing, null);
  assert.equal(c.marketingAsked, false);
  const r = await fetch(base + '/me/marketing/seen', { method: 'POST', headers });
  assert.equal(r.status, 200);
  c = await me();
  assert.equal(c.marketing, null);
  assert.equal(c.marketingAsked, true);
});

test('fenêtre des offres : une réponse compte comme déjà montrée', { skip }, async () => {
  await db.query('UPDATE clients SET marketing_asked_at = NULL WHERE id = $1', [client.id]);
  await fetch(base + '/me/marketing', { method: 'POST', headers, body: JSON.stringify({ optin: false }) });
  const c = await me();
  assert.equal(c.marketing, false);
  assert.equal(c.marketingAsked, true);
});
