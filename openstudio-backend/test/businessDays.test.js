'use strict';
const test = require('node:test');
const assert = require('node:assert');
const bd = require('../src/businessDays');

test('jours ouvrés : week-end détecté, décalage au lundi ou au vendredi', () => {
  assert.equal(bd.isWeekend('2026-12-05'), true);  // samedi
  assert.equal(bd.isWeekend('2026-12-06'), true);  // dimanche
  assert.equal(bd.isWeekend('2026-12-07'), false); // lundi
  assert.equal(bd.nextBusinessDay('2026-12-05'), '2026-12-07');
  assert.equal(bd.nextBusinessDay('2026-12-06'), '2026-12-07');
  assert.equal(bd.nextBusinessDay('2026-12-08'), '2026-12-08');
  assert.equal(bd.previousBusinessDay('2026-12-06'), '2026-12-04');
});

test('relances client : J+n, décalées au lundi si week-end', () => {
  // diffusions le lundi, le mercredi et le vendredi
  assert.equal(bd.relanceDay('2026-12-07', 2), '2026-12-09');  // lundi + 2 = mercredi
  assert.equal(bd.relanceDay('2026-12-09', 2), '2026-12-11');  // mercredi + 2 = vendredi
  assert.equal(bd.relanceDay('2026-12-11', 2), '2026-12-14');  // vendredi + 2 = dimanche → lundi
  assert.equal(bd.relanceDay('2026-12-07', 20), '2026-12-28'); // lundi + 20 = dimanche → lundi
  assert.equal(bd.relanceDay('2026-12-09', 30), '2027-01-08'); // mercredi + 30 = vendredi
});
