'use strict';
/**
 * Avertissement avant suppression des vidéos (CGV, article 18) : envoyé 30 jours avant la suppression,
 * après 11 mois sans connexion. Une simple connexion à l'espace client repousse la suppression.
 */
const { layout, button, esc, C, FONT, TITLE_FONT } = require('./layout');
const { firstName } = require('./firstName');

const day = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });

/**
 * @param {{ name?: string, company?: string, deleteOn: Date|string, link: string }} v
 */
function retentionWarningEmail(v) {
  const first = firstName(v.name, v.company);
  const hello = first ? `Bonjour ${esc(first)}` : 'Bonjour';
  const when = day(v.deleteOn);
  const subject = `Vos vidéos OpenStudio seront supprimées le ${when}`;
  const body = `
<tr><td class="os-pad" style="padding:40px 40px 0;font-family:${FONT}">
  <h1 class="os-h1" style="margin:0;font-family:${TITLE_FONT};font-weight:700;font-size:30px;line-height:1.2;color:${C.navy}">Vos vidéos seront supprimées le ${esc(when)}.</h1>
  <p style="margin:16px 0 0;font-size:16px;line-height:1.6;color:${C.text}">${hello}, vous ne vous êtes pas connecté à votre espace OpenStudio depuis bientôt un an. Comme prévu par nos conditions générales, vos vidéos (émissions, capsules, teasers, vidéos sous-titrées) seront supprimées de nos serveurs le ${esc(when)}.</p>
  <p style="margin:16px 0 0;font-size:16px;line-height:1.6;color:${C.text}"><b style="font-weight:600;color:${C.navy}">Pour les conserver, il suffit de vous connecter à votre espace avant cette date.</b> Pensez aussi à télécharger les vidéos que vous souhaitez garder.</p>
</td></tr>
<tr><td class="os-pad" style="padding:28px 40px 40px">${button(v.link, 'Accéder à mon espace')}</td></tr>`;
  const text = [
    `${first ? `Bonjour ${first}` : 'Bonjour'},`,
    '',
    `Vous ne vous êtes pas connecté à votre espace OpenStudio depuis bientôt un an. Comme prévu par nos conditions générales, vos vidéos seront supprimées de nos serveurs le ${when}.`,
    '',
    'Pour les conserver, il suffit de vous connecter à votre espace avant cette date. Pensez aussi à télécharger les vidéos que vous souhaitez garder.',
    '',
    `Votre espace : ${v.link}`,
    '',
    'L’équipe OpenMedias',
  ].join('\n');
  return { subject, html: layout({ title: subject, preheader: 'Une connexion à votre espace suffit à les conserver.', kicker: 'OpenStudio · Vos vidéos', body }), text };
}

module.exports = { retentionWarningEmail };
