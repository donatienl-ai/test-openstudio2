'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { firstName, salutation } = require('../src/emails/firstName');

test('prénom : premier mot du champ Name quand il ressemble à un prénom', () => {
  const cas = {
    'Marion Durand': 'Bonjour Marion,',
    'JEAN-PIERRE MARTIN': 'Bonjour Jean-Pierre,',
    'élodie petit': 'Bonjour Élodie,',
    '  Claire   Dumas ': 'Bonjour Claire,',
    'Hôtel du Lac': 'Bonjour,',
    'HOTEL Le Grand Large': 'Bonjour,',
    'Restaurant Chez Paul': 'Bonjour,',
    'Le Petit Bistrot': 'Bonjour,',
    'Cabinet Lefèvre & Associés': 'Bonjour,',
    'SARL Bati Concept': 'Bonjour,',
    'Ecoval Industrie SAS': 'Bonjour,',
    'M. Dupont': 'Bonjour,',
    'Mme Claire Martin': 'Bonjour,',
    'Dr Laurent Morel': 'Bonjour,',
    'J. Martin': 'Bonjour,',
    'Dupont': 'Bonjour,',
    '': 'Bonjour,',
  };
  for (const [name, expected] of Object.entries(cas)) assert.equal(salutation(name), expected, name);
  assert.equal(salutation(null), 'Bonjour,');
  assert.equal(salutation(undefined), 'Bonjour,');
});

test('prénom : nom identique à la raison sociale → pas de prénom', () => {
  assert.equal(firstName('Atelier Martin', 'Atelier Martin'), '');
  assert.equal(firstName('Nova Conseil', 'nova conseil'), '');
  assert.equal(firstName('Marion Durand', 'Nova Conseil'), 'Marion');
});
