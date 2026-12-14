'use strict';
/** Conservation des vidéos (CGV, article 18) : date annoncée et e-mail d'avertissement. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { deleteDate } = require('../src/retention');
const { retentionWarningEmail } = require('../src/emails/retentionWarning');

const cfg = { inactivityDays: 365, warnDaysBefore: 30 };
const DAY = 86400_000;

test('suppression annoncée 12 mois après la dernière connexion', () => {
  const now = new Date('2027-12-01T10:00:00Z');
  const last = new Date(now.getTime() - 335 * DAY);
  assert.equal(deleteDate(last, cfg, now).toISOString(), new Date(last.getTime() + 365 * DAY).toISOString());
});

test('avertissement en retard : toujours au moins 30 jours de préavis', () => {
  const now = new Date('2027-12-01T10:00:00Z');
  const last = new Date(now.getTime() - 400 * DAY);
  assert.equal(deleteDate(last, cfg, now).toISOString(), new Date(now.getTime() + 30 * DAY).toISOString());
});

test('e-mail : date, lien et « une connexion suffit »', () => {
  const m = retentionWarningEmail({ name: 'Claire Dumas', company: 'Ecoval', deleteOn: '2027-12-31T12:00:00Z', link: 'https://espace.example' });
  assert.match(m.subject, /31 décembre 2027/);
  assert.match(m.html, /https:\/\/espace\.example/);
  assert.match(m.text, /Bonjour Claire/);
  assert.match(m.text, /il suffit de vous connecter/);
});
