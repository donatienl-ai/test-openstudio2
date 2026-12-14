'use strict';
/** Réseaux sociaux simulés (SOCIAL_SIMULATION_CLIENTS) : rien n'est envoyé à Upload-Post. */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SOCIAL_SIMULATION_CLIENTS = '11111111-1111-4111-8111-111111111111';
const sim = require('../src/social/simulation');

test('seuls les clients listés sont simulés, et leurs appels ne partent pas chez Upload-Post', async () => {
  assert.equal(sim.isSimClient('11111111-1111-4111-8111-111111111111'), true);
  assert.equal(sim.isSimClient('22222222-2222-4222-8222-222222222222'), false);
  const calls = [];
  const real = new Proxy({}, { get: (_, k) => async () => { calls.push(k); return { real: true }; } });
  const up = sim.wrap(real);
  const u = sim.simUsername('11111111-1111-4111-8111-111111111111');
  const p = await up.getProfile(u);
  assert.deepEqual(Object.keys(p.social_accounts), ['youtube', 'instagram', 'tiktok', 'linkedin', 'facebook']);
  assert.ok(p.selected_page_id);
  const r = await up.uploadVideo({ user: u, 'platform[]': ['linkedin', 'instagram'], instagram_title: 'Texte [échec]', linkedin_description: 'ok' });
  assert.match(r.request_id, /^sim-/);
  assert.deepEqual(calls, [], 'aucun appel réel');
  // Un vrai profil passe toujours par le vrai client
  await up.getProfile('11111111-1111-4111-8111-111111111111');
  assert.deepEqual(calls, ['getProfile']);
});

test('publication simulée : en cours, puis publiée (sauf le réseau marqué [échec]), statistiques fictives', async () => {
  const id = `sim-${Date.now() - 60_000}-linkedin.instagram-instagram-abc123`;
  const s = await sim.fake.getStatus({ requestId: id });
  assert.equal(s.status, 'completed');
  const by = Object.fromEntries(s.results.map((x) => [x.platform, x]));
  assert.equal(by.linkedin.success, true);
  assert.match(by.linkedin.url, /^https:\/\/example\.com\//);
  assert.equal(by.instagram.success, false);
  const recent = await sim.fake.getStatus({ requestId: `sim-${Date.now()}-linkedin-ok-abc123` });
  assert.equal(recent.status, 'in_progress');
  const a = await sim.fake.getPostAnalytics(id);
  assert.ok(a.platforms.linkedin.post_metrics.views > 0);
  assert.equal(a.platforms.instagram, undefined);
  assert.deepEqual(await sim.fake.getPostAnalytics(id), a, 'chiffres stables');
});
