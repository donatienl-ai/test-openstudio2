'use strict';
/**
 * Prénom du client pour les e-mails, à partir du champ « Name » (contact Salesforce).
 *
 * Règle : on prend le premier mot seulement s'il ressemble à un prénom.
 * Dans le doute, on renvoie '' → l'e-mail dit simplement « Bonjour, ».
 *
 *   « Marion Durand »        → « Marion »
 *   « JEAN-PIERRE MARTIN »   → « Jean-Pierre »
 *   « Hôtel du Lac »         → ''   (type d'établissement)
 *   « Ecoval Industrie SAS » → ''   (marqueur d'entreprise dans le nom)
 *   « Mme Claire Martin »    → ''   (civilité : impossible de savoir si le mot suivant est le prénom)
 *   « Dupont »               → ''   (un seul mot : nom de famille ou raison sociale)
 *
 * Limite connue : « Dupont Jean » (nom saisi avant le prénom) donnera « Dupont ».
 * Pour compléter les exclusions, ajouter le mot en minuscules et sans accent dans la liste concernée.
 */

// Mots qui, en PREMIÈRE position, indiquent que ce n'est pas un prénom.
const FIRST_WORD_EXCLUDED = new Set([
  // civilités / titres
  'm', 'mr', 'mme', 'mlle', 'madame', 'monsieur', 'mademoiselle', 'dr', 'docteur',
  'me', 'maitre', 'pr', 'professeur',
  // types d'établissements / commerces
  'hotel', 'restaurant', 'brasserie', 'cafe', 'bar', 'bistrot', 'boulangerie',
  'patisserie', 'boucherie', 'charcuterie', 'pharmacie', 'garage', 'cabinet',
  'agence', 'societe', 'groupe', 'group', 'entreprise', 'maison', 'domaine', 'chateau',
  'clinique', 'centre', 'institut', 'atelier', 'studio', 'salon', 'boutique',
  'magasin', 'camping', 'residence', 'auberge', 'ferme', 'cave', 'laboratoire',
  'labo', 'association', 'mairie', 'ville', 'office', 'spa', 'imprimerie',
  'menuiserie', 'plomberie', 'transports', 'transport', 'immobilier', 'cuisine',
  'cuisines', 'bijouterie', 'optique', 'librairie', 'fromagerie', 'traiteur',
  'ecole', 'academie', 'club', 'golf', 'hopital', 'ehpad', 'fondation',
  // articles / mots de liaison
  'le', 'la', 'les', 'l', 'au', 'aux', 'du', 'des', 'de', 'd', 'chez', 'the',
  // adresses génériques
  'contact', 'info', 'infos', 'accueil', 'service', 'direction', 'compta',
  'comptabilite', 'team', 'equipe', 'admin', 'commercial',
]);

// Mots qui, PARTOUT dans le nom, indiquent une entreprise (« Ecoval Industrie SAS »).
const COMPANY_MARKERS = new Set([
  'sarl', 'sas', 'sasu', 'eurl', 'sa', 'sci', 'scp', 'selarl', 'earl', 'gaec',
  'eirl', 'ets', 'etablissements', 'scop', 'group', 'groupe', 'industrie',
  'industries', 'societe', 'associes', 'holding', 'france', 'international',
]);

const simplify = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// « JEAN-PIERRE » / « jean-pierre » → « Jean-Pierre »
const capitalize = (w) => w.toLowerCase().split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-');

/**
 * @param {string} name       champ « Name » du contact (« Marion Durand »)
 * @param {string} [company]  raison sociale : si le nom est identique, ce n'est pas une personne
 * @returns {string} le prénom, ou '' si on n'est pas sûr
 */
function firstName(name, company) {
  const n = String(name || '').trim();
  if (!n) return '';
  if (company && simplify(n) === simplify(String(company).trim())) return '';

  const words = n.split(/\s+/);
  if (words.length < 2) return '';

  const first = words[0];
  // lettres (accents compris) et tirets uniquement, au moins 2 lettres
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ]+(-[A-Za-zÀ-ÖØ-öø-ÿ]+)*$/.test(first)) return '';
  if (first.replace(/-/g, '').length < 2) return '';
  if (FIRST_WORD_EXCLUDED.has(simplify(first))) return '';
  if (words.some((w) => COMPANY_MARKERS.has(simplify(w.replace(/[^\p{L}]/gu, ''))))) return '';

  return capitalize(first);
}

/** Formule d'appel prête à l'emploi : « Bonjour Marion, » ou « Bonjour, ». */
function salutation(name, company) {
  const f = firstName(name, company);
  return f ? `Bonjour ${f},` : 'Bonjour,';
}

module.exports = { firstName, salutation };
