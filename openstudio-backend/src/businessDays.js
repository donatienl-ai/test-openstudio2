'use strict';
/**
 * Jours ouvrés (B2B) : aucun e-mail programmé ne part le samedi ni le dimanche.
 * Dates au format AAAA-MM-JJ (jour de Paris). Les jours fériés ne sont pas gérés.
 */

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Samedi ou dimanche. */
function isWeekend(iso) {
  const wd = new Date(`${iso}T12:00:00Z`).getUTCDay(); // 0 = dimanche, 6 = samedi
  return wd === 0 || wd === 6;
}

/** Le jour même s'il est ouvré, sinon le lundi suivant. */
function nextBusinessDay(iso) {
  let day = iso;
  while (isWeekend(day)) day = addDays(day, 1);
  return day;
}

/** Le jour même s'il est ouvré, sinon le vendredi précédent. */
function previousBusinessDay(iso) {
  let day = iso;
  while (isWeekend(day)) day = addDays(day, -1);
  return day;
}

/**
 * Jour d'envoi d'une relance client à J+n : décalée au lundi si elle tombe un week-end.
 * Ex. diffusion le vendredi, relance à J+2 → dimanche → envoyée le lundi.
 */
function relanceDay(baseIso, n) {
  return nextBusinessDay(addDays(baseIso, n));
}

module.exports = { addDays, isWeekend, nextBusinessDay, previousBusinessDay, relanceDay };
