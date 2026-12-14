'use strict';
/**
 * Accès aux commandes. Toutes les transitions d'état sont ATOMIQUES (UPDATE … WHERE status = …),
 * ce qui garantit l'idempotence : un même événement reçu deux fois ne produit qu'un effet.
 *
 * Cycle de vie :
 *   draft → validated → paid → submitting → processing → opus_done → postprocessing → ready
 *   (sous-titres avec fichier fourni : paid → submitting → opus_done directement, sans OpusClip)
 *                                                    ↘ error (à toute étape)      dry_run (mode test)
 */
const crypto = require('crypto');
const db = require('./db');
const { newAccessToken } = require('./auth');

const { VIDEO_TYPES } = require('./opusclip/payload');

async function create({ type, options, client, clientId }) {
  const id = crypto.randomUUID();
  const token = newAccessToken();
  const { rows } = await db.query(
    `INSERT INTO orders (id, access_token, type, status, options, client, client_id)
     VALUES ($1, $2, $3, 'draft', $4, $5, $6) RETURNING *`,
    [id, token, type, JSON.stringify(options), JSON.stringify(client || {}), clientId || null]
  );
  await db.logEvent(id, 'created', { type });
  return rows[0];
}

/**
 * Double clic : même client, même création (type et options identiques) il y a moins de `seconds` secondes,
 * pas en erreur. Renvoie cette commande au lieu d'en créer une seconde (et de débiter deux fois).
 */
async function findRecentDuplicate({ type, options, clientId }, seconds = 60) {
  if (!clientId) return null;
  const { rows } = await db.query(
    `SELECT * FROM orders WHERE client_id = $1 AND type = $2 AND options = $3::jsonb AND status <> 'error'
       AND created_at > now() - make_interval(secs => $4) ORDER BY created_at DESC LIMIT 1`,
    [clientId, type, JSON.stringify(options || {}), seconds]
  );
  return rows[0] || null;
}

async function get(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
  return rows[0] || null;
}

async function getByProjectId(projectId) {
  const { rows } = await db.query('SELECT * FROM orders WHERE opus_project_id = $1', [String(projectId)]);
  return rows[0] || null;
}

/** draft → validated (une seule fois). */
async function markValidated(id, normalizedOptions, subtitleMode) {
  const { rows } = await db.query(
    `UPDATE orders SET status = 'validated', options = $2, subtitle_mode = $3, updated_at = now()
     WHERE id = $1 AND status = 'draft' RETURNING *`,
    [id, JSON.stringify(normalizedOptions), subtitleMode]
  );
  if (rows[0]) await db.logEvent(id, 'validated');
  return rows[0] || null;
}

/** validated + non payée → paid. Idempotent : renvoie null si déjà payée. */
async function markPaid(id, paymentRef) {
  const { rows } = await db.query(
    `UPDATE orders SET payment_status = 'paid', payment_ref = $2, status = 'paid', updated_at = now()
     WHERE id = $1 AND status = 'validated' AND payment_status <> 'paid' RETURNING *`,
    [id, paymentRef]
  );
  if (rows[0]) await db.logEvent(id, 'paid', { paymentRef });
  return rows[0] || null;
}

/** Réserve atomiquement la prochaine commande dans l'état `from` et la passe à `to`. */
async function claimNext(from, to, extraWhere = '') {
  const { rows } = await db.query(
    `UPDATE orders SET status = $2, updated_at = now()
     WHERE id = (
       SELECT id FROM orders WHERE status = $1 ${extraWhere}
       ORDER BY updated_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
     ) RETURNING *`,
    [from, to]
  );
  return rows[0] || null;
}

/** Réserve une commande « processing » dont la dernière vérification est trop ancienne. */
async function claimDuePoll(intervalSec) {
  const { rows } = await db.query(
    `UPDATE orders SET last_polled_at = now()
     WHERE id = (
       SELECT id FROM orders
       WHERE status = 'processing'
         AND (last_polled_at IS NULL OR last_polled_at < now() - make_interval(secs => $1))
       ORDER BY last_polled_at ASC NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED
     ) RETURNING *`,
    [intervalSec]
  );
  return rows[0] || null;
}

async function setProcessing(id, projectId, payload, estimatedCredits) {
  await db.query(
    `UPDATE orders SET status = 'processing', opus_project_id = $2, opus_payload = $3,
       estimated_credits = $4, submitted_at = now(), updated_at = now()
     WHERE id = $1`,
    [id, projectId, JSON.stringify(payload), estimatedCredits]
  );
  await db.logEvent(id, 'submitted', { projectId });
}

/** Enregistre l'identifiant de projet dès sa création (protection contre une double soumission). */
async function saveProjectId(id, projectId) {
  await db.query('UPDATE orders SET opus_project_id = $2, updated_at = now() WHERE id = $1', [id, projectId]);
}

/** processing → opus_done (webhook ou polling). Idempotent. */
async function markOpusDone(id, source) {
  const { rows } = await db.query(
    `UPDATE orders SET status = 'opus_done', updated_at = now(),
       webhook_received_at = CASE WHEN $2 = 'webhook' THEN now() ELSE webhook_received_at END
     WHERE id = $1 AND status = 'processing' RETURNING *`,
    [id, source]
  );
  if (rows[0]) await db.logEvent(id, 'opus_done', { source });
  return rows[0] || null;
}

async function setStatus(id, status, fields = {}) {
  const sets = ['status = $2', 'updated_at = now()'];
  const params = [id, status];
  for (const [k, v] of Object.entries(fields)) {
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  await db.query(`UPDATE orders SET ${sets.join(', ')} WHERE id = $1`, params);
  await db.logEvent(id, status, fields.error ? { error: fields.error } : null);
  if (status === 'error') {
    await refundCredits(id);
    notifyError(id, fields.error).catch((e) => console.error(`[order ${id}] alerte « commande en erreur » non envoyée : ${e.message}`));
  }
}

/** E-mail « commande en erreur » (aussi utilisé pour l'e-mail de test du back-office). */
function errorEmail(o, message) {
  const config = require('./config');
  const kind = o.type === 'subtitles' ? 'Interview sous-titrée' : o.options && o.options.kind === 'teaser' ? 'Teaser' : 'Capsules';
  const text = [
    `Une création a échoué pour ${o.company || o.name || 'un client'} : ${kind}${o.options && o.options.duration ? ` ${o.options.duration} s` : ''}.`,
    '',
    `Erreur : ${message || 'inconnue'}`,
    '',
    'Les crédits ont été rendus au client. La commande peut être relancée depuis le back-office (Commandes → En erreur).',
    ...(config.admin.origin ? ['', `${config.admin.origin}/#commandes/c/${o.id}`] : []),
    '',
    'OpenStudio',
  ].join('\n');
  return { subject: `Commande en erreur : ${kind} — ${o.company || o.name || 'client'}`, text, customId: `alerte-erreur-${o.id}` };
}

/** Alerte « commande en erreur » à l'équipe (back-office → Alertes). */
async function notifyError(id, message) {
  if (!(await require('./emails/settings').isEnabled('erreurs'))) return; // en pause (back-office → E-mails)
  const to = await require('./admin/alerts').recipients('erreurs');
  if (!to.length) return;
  const { rows } = await db.query('SELECT o.id, o.type, o.options, o.client_id, c.company, c.name FROM orders o LEFT JOIN clients c ON c.id = o.client_id WHERE o.id = $1', [id]);
  const o = rows[0];
  if (!o || !o.client_id) return; // commandes de test sans client : pas d'alerte
  await require('./mailer').send({ ...errorEmail(o, message), to: to.map((email) => ({ email })) });
}

/** Commande en échec : les crédits du client lui sont rendus (sans effet s'ils l'ont déjà été). */
async function refundCredits(id) {
  try {
    await require('./credits/service').refundOrder(id);
  } catch (e) {
    console.error(`[order ${id}] remboursement des crédits impossible : ${e.message}`);
  }
}

async function fail(id, message) {
  console.error(`[order ${id}] ERREUR : ${message}`);
  await setStatus(id, 'error', { error: String(message).slice(0, 2000) });
}

async function setPollClipCount(id, count) {
  await db.query('UPDATE orders SET poll_clip_count = $2 WHERE id = $1', [id, count]);
}

/** Remet en file les commandes restées bloquées dans un état transitoire (redémarrage du service). */
/**
 * Au démarrage : une finalisation « en cours » a forcément été interrompue (une seule instance).
 * Elle est relancée ; les clips déjà livrés ne sont pas refaits.
 */
async function recoverInterruptedFinalizations(maxRestarts = 3) {
  // Au-delà de maxRestarts redémarrages pendant la même finalisation (ex. mémoire insuffisante),
  // la commande passe en erreur au lieu de faire redémarrer le service en boucle.
  const { rows: stop } = await db.query(
    `UPDATE orders SET status = 'error', updated_at = now(),
       error = 'Post-traitement : le service a redémarré ' || (finalize_restarts + 1) || ' fois pendant l''habillage (mémoire insuffisante ?)'
     WHERE status = 'postprocessing' AND finalize_restarts + 1 >= $1 RETURNING id`,
    [maxRestarts]
  );
  for (const r of stop) {
    console.error(`[order ${r.id}] ERREUR : finalisation abandonnée après ${maxRestarts} redémarrages`);
    await refundCredits(r.id);
  }
  const { rowCount } = await db.query(
    `UPDATE orders SET status = 'opus_done', finalize_restarts = finalize_restarts + 1, updated_at = now()
     WHERE status = 'postprocessing'`
  );
  return rowCount;
}

async function recoverStuck(minutes = 30) {
  await db.query(
    `UPDATE orders SET status = CASE WHEN opus_project_id IS NULL THEN 'paid' ELSE 'processing' END, updated_at = now()
     WHERE status = 'submitting' AND updated_at < now() - make_interval(mins => $1)`,
    [minutes]
  );
  await db.query(
    `UPDATE orders SET status = 'opus_done', updated_at = now()
     WHERE status = 'postprocessing' AND updated_at < now() - make_interval(mins => $1)`,
    [minutes * 4]
  );
}

// --- Livrables ---

async function addDeliverable(d) {
  await db.query(
    `INSERT INTO deliverables (id, order_id, storage_key, file_name, title, duration_ms, size_bytes, opus_clip_id, expires_at, transcript)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (order_id, opus_clip_id) DO NOTHING`,
    [crypto.randomUUID(), d.orderId, d.storageKey, d.fileName, d.title, d.durationMs, d.sizeBytes, d.opusClipId, d.expiresAt, d.transcript || null]
  );
}

async function listDeliverables(orderId) {
  const { rows } = await db.query(
    'SELECT * FROM deliverables WHERE order_id = $1 AND purged = false ORDER BY file_name ASC',
    [orderId]
  );
  return rows;
}

async function existingClipIds(orderId) {
  const { rows } = await db.query('SELECT opus_clip_id FROM deliverables WHERE order_id = $1', [orderId]);
  return new Set(rows.map((r) => r.opus_clip_id));
}

/** États où une création peut être supprimée (rien n'est en cours de fabrication). */
const DELETABLE = ['draft', 'validated', 'ready', 'error', 'dry_run'];

/**
 * Supprime définitivement une création : fichiers livrés effacés du stockage, puis la commande
 * (livrables, légendes et événements suivent ; les publications gardent leur historique).
 * Les crédits ne sont pas rendus. Renvoie le nombre de fichiers effacés, ou null si impossible.
 */
async function deleteOrder(id, { clientId = null } = {}) {
  const { rows } = await db.query(
    `SELECT id, status FROM orders WHERE id = $1 ${clientId ? 'AND client_id = $2' : ''}`,
    clientId ? [id, clientId] : [id]
  );
  const o = rows[0];
  if (!o) return null;
  if (!DELETABLE.includes(o.status)) throw Object.assign(new Error('Création en cours de fabrication : attendez qu’elle soit terminée pour la supprimer.'), { status: 409 });
  const files = await db.query('SELECT storage_key FROM deliverables WHERE order_id = $1 AND purged = false', [id]);
  let removed = 0;
  for (const f of files.rows) {
    try { await require('./storage').remove(f.storage_key); removed++; } catch (e) { console.error(`[order ${id}] fichier non effacé (${f.storage_key}) : ${e.message}`); }
  }
  await db.query(`DELETE FROM orders WHERE id = $1 AND status = ANY(string_to_array($2, ','))`, [id, DELETABLE.join(',')]);
  return { files: removed };
}

async function listForClient(clientId) {
  const { rows } = await db.query(
    'SELECT * FROM orders WHERE client_id = $1 ORDER BY created_at DESC LIMIT 200',
    [clientId]
  );
  return rows;
}

async function listEvents(orderId) {
  const { rows } = await db.query(
    'SELECT kind, detail, created_at FROM order_events WHERE order_id = $1 ORDER BY id ASC',
    [orderId]
  );
  return rows;
}

// --- Crédits ---

async function creditsUsed() {
  const { rows } = await db.query('SELECT COALESCE(SUM(credits), 0) AS used FROM credit_ledger');
  return Number(rows[0].used);
}

async function recordCredits(orderId, credits, note) {
  await db.query('INSERT INTO credit_ledger (order_id, credits, note) VALUES ($1, $2, $3)', [orderId, credits, note]);
}

module.exports = {
  findRecentDuplicate,
  errorEmail,
  recoverInterruptedFinalizations,
  VIDEO_TYPES,
  create,
  get,
  getByProjectId,
  markValidated,
  markPaid,
  claimNext,
  claimDuePoll,
  setProcessing,
  saveProjectId,
  markOpusDone,
  setStatus,
  fail,
  setPollClipCount,
  recoverStuck,
  addDeliverable,
  listDeliverables,
  existingClipIds,
  listEvents,
  listForClient,
  deleteOrder,
  DELETABLE,
  creditsUsed,
  recordCredits,
};
