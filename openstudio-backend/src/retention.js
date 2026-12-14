'use strict';
/**
 * Conservation des fichiers (CGV, article 18) : les vidéos sources et les vidéos livrées d'un client sont
 * conservées tant qu'il se connecte. Après `inactivityDays` jours sans connexion (12 mois), elles sont
 * supprimées du stockage, après un e-mail d'avertissement envoyé `warnDaysBefore` jours avant (30 jours).
 * Une connexion repousse la suppression (et un nouvel avertissement sera envoyé l'année suivante).
 * Les logos et la fiche du client ne sont pas supprimés.
 *
 * Dernière activité = dernière connexion à l'espace (last_seen_at), sinon création de la fiche.
 * Garde-fou : jamais de suppression sans avertissement envoyé au moins `warnDaysBefore` jours avant,
 * même si l'e-mail est parti en retard (serveur arrêté, e-mail en échec).
 */
const config = require('./config');
const db = require('./db');
const storage = require('./storage');
const mailer = require('./mailer');
const { retentionWarningEmail } = require('./emails/retentionWarning');

const ACTIVITY = 'GREATEST(c.created_at, COALESCE(c.last_seen_at, c.created_at))';
// Le client a-t-il encore des fichiers dans le stockage ?
const HAS_FILES = `(EXISTS (SELECT 1 FROM client_videos v WHERE v.client_id = c.id AND v.active = true)
  OR EXISTS (SELECT 1 FROM deliverables d JOIN orders o ON o.id = d.order_id WHERE o.client_id = c.id AND d.purged = false))`;

/** Clients à avertir : inactifs depuis (12 mois − 30 jours), pas encore avertis depuis leur dernière connexion. */
async function dueForWarning(limit = 20, cfg = config.retention) {
  const { rows } = await db.query(
    `SELECT c.*, ${ACTIVITY} AS last_activity FROM clients c
      WHERE c.email IS NOT NULL AND c.email <> ''
        AND ${ACTIVITY} <= now() - make_interval(days => $1)
        AND (c.retention_warned_at IS NULL OR c.retention_warned_at < ${ACTIVITY})
        AND ${HAS_FILES}
      ORDER BY ${ACTIVITY} ASC LIMIT $2`,
    [cfg.inactivityDays - cfg.warnDaysBefore, limit]
  );
  return rows;
}

/** Clients dont les fichiers doivent être supprimés : 12 mois sans connexion ET averti depuis au moins 30 jours. */
async function dueForPurge(limit = 10, cfg = config.retention) {
  const { rows } = await db.query(
    `SELECT c.id, c.name FROM clients c
      WHERE ${ACTIVITY} <= now() - make_interval(days => $1)
        AND c.retention_warned_at IS NOT NULL AND c.retention_warned_at >= ${ACTIVITY}
        AND c.retention_warned_at <= now() - make_interval(days => $2)
        AND ${HAS_FILES}
      ORDER BY ${ACTIVITY} ASC LIMIT $3`,
    [cfg.inactivityDays, cfg.warnDaysBefore, limit]
  );
  return rows;
}

/** Date de suppression annoncée : la plus tardive entre (dernière activité + 12 mois) et (aujourd'hui + 30 jours). */
function deleteDate(lastActivity, cfg = config.retention, now = new Date()) {
  const byActivity = new Date(new Date(lastActivity).getTime() + cfg.inactivityDays * 86400_000);
  const byNotice = new Date(now.getTime() + cfg.warnDaysBefore * 86400_000);
  return byActivity > byNotice ? byActivity : byNotice;
}

async function warn(client, { send = mailer.send } = {}) {
  const link = config.clientSiteUrl || (config.frontendOrigins[0] || '');
  const m = retentionWarningEmail({ name: client.name, company: client.company, deleteOn: deleteDate(client.last_activity), link });
  await send({ to: { email: client.email, name: client.name || undefined }, subject: m.subject, html: m.html, text: m.text, customId: `conservation-${client.id}` });
  await db.query('UPDATE clients SET retention_warned_at = now() WHERE id = $1', [client.id]);
  console.log(`[conservation] avertissement envoyé : ${client.name || client.id} (suppression le ${deleteDate(client.last_activity).toISOString().slice(0, 10)})`);
}

/** Toutes les clés de stockage des vidéos d'un client : sources, fichiers déposés pour ses commandes, livrables. */
async function clientVideoKeys(clientId) {
  const keys = new Set();
  const videos = await db.query('SELECT source_key FROM client_videos WHERE client_id = $1 AND active = true', [clientId]);
  for (const r of videos.rows) if (r.source_key) keys.add(r.source_key);
  const ords = await db.query("SELECT options->>'sourceKey' AS a, options->>'videoKey' AS b, options->>'transcriptKey' AS t FROM orders WHERE client_id = $1", [clientId]);
  for (const r of ords.rows) for (const k of [r.a, r.b, r.t]) if (k) keys.add(k);
  const files = await db.query('SELECT d.storage_key FROM deliverables d JOIN orders o ON o.id = d.order_id WHERE o.client_id = $1 AND d.purged = false', [clientId]);
  for (const r of files.rows) if (r.storage_key) keys.add(r.storage_key);
  return [...keys];
}

/** Supprime les vidéos du client du stockage. Une clé en échec est retentée au prochain passage. */
async function purgeClient(client, { remove = storage.remove } = {}) {
  const keys = await clientVideoKeys(client.id);
  let failed = 0;
  for (const key of keys) {
    try { await remove(key); } catch (e) { failed += 1; console.warn(`[conservation] ${key} : ${e.message}`); }
  }
  if (failed) return { removed: keys.length - failed, failed };
  await db.query(
    `UPDATE deliverables SET purged = true WHERE purged = false AND order_id IN (SELECT id FROM orders WHERE client_id = $1)`, [client.id]
  );
  await db.query('UPDATE client_videos SET active = false WHERE client_id = $1', [client.id]);
  await db.query('UPDATE clients SET files_purged_at = now() WHERE id = $1', [client.id]);
  console.log(`[conservation] vidéos supprimées : ${client.name || client.id} (${keys.length} fichier(s))`);
  return { removed: keys.length, failed: 0 };
}

/** Passage quotidien (depuis le worker) : avertissements, puis suppressions dues. */
async function run({ send = mailer.send, remove = storage.remove } = {}) {
  if (!config.retention.enabled) return { warned: 0, purged: 0 };
  let warned = 0; let purged = 0;
  if (!mailer.problem() || send !== mailer.send) {
    for (const c of await dueForWarning()) {
      try { await warn(c, { send }); warned += 1; } catch (e) { console.warn(`[conservation] e-mail à ${c.id} : ${e.message}`); }
    }
  }
  for (const c of await dueForPurge()) {
    const r = await purgeClient(c, { remove });
    if (!r.failed) purged += 1;
  }
  return { warned, purged };
}

module.exports = { run, dueForWarning, dueForPurge, deleteDate, clientVideoKeys, purgeClient, warn };
