'use strict';
/**
 * Stockage objet compatible S3 (Cloudflare R2 ou AWS S3).
 * Interface volontairement réduite pour pouvoir changer de fournisseur.
 */
const fs = require('fs');
const { pipeline } = require('stream/promises');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  PutBucketCorsCommand,
  GetBucketCorsCommand,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const config = require('./config');

const s3 = new S3Client({
  region: config.storage.region,
  endpoint: config.storage.endpoint,
  forcePathStyle: Boolean(config.storage.endpoint),
  credentials: {
    accessKeyId: config.storage.accessKeyId,
    secretAccessKey: config.storage.secretAccessKey,
  },
});
const Bucket = config.storage.bucket;

/** URL signée pour un envoi direct depuis le navigateur (PUT). */
function presignUpload(key, contentType, ttlSec = 3600) {
  return getSignedUrl(s3, new PutObjectCommand({ Bucket, Key: key, ContentType: contentType }), { expiresIn: ttlSec });
}

/** URL signée de lecture. disposition = 'attachment' (téléchargement) ou 'inline' (aperçu). */
// Types forcés à la lecture : Safari (iPhone) refuse de lire une vidéo servie en application/octet-stream,
// ce que Chrome tolère (fichiers déposés sans type ou avec un type générique).
const INLINE_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

/** En-tête Content-Disposition sûr : nom ASCII + nom UTF-8 encodé (RFC 6266 / 5987), accents et tirets compris. */
function contentDisposition(disposition, fileName) {
  const name = String(fileName || 'video.mp4').replace(/[\r\n"\\]/g, '');
  const ascii = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function presignDownload(key, fileName, disposition = 'attachment', ttlSec = config.storage.urlTtlSec) {
  const ext = (String(key).match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
  const type = disposition === 'inline' ? INLINE_TYPES[ext] : undefined;
  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket,
      Key: key,
      ResponseContentDisposition: contentDisposition(disposition, fileName),
      ...(type ? { ResponseContentType: type } : {}),
    }),
    { expiresIn: ttlSec }
  );
}

async function head(key) {
  try {
    const r = await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
    return { exists: true, size: Number(r.ContentLength || 0), contentType: r.ContentType };
  } catch (e) {
    if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return { exists: false };
    throw readableError(e);
  }
}

/**
 * Une vérification (HEAD) refusée ne renvoie aucun texte : le SDK affiche « UnknownError ».
 * On le remplace par la cause probable, pour les logs et le back-office.
 */
function readableError(e) {
  const status = e?.$metadata?.httpStatusCode;
  if (status === 403) {
    return new Error('Stockage Backblaze : accès refusé (403). Cause la plus fréquente : plafond journalier de téléchargement atteint (Backblaze → Caps & Alerts) ; sinon clé de stockage invalide.');
  }
  if (status === 401) return new Error('Stockage Backblaze : clé refusée (401). Vérifiez STORAGE_ACCESS_KEY_ID et STORAGE_SECRET_ACCESS_KEY sur Render.');
  if (e && (e.name === 'UnknownError' || e.message === 'UnknownError') && status) return new Error(`Stockage Backblaze : erreur ${status} sans détail`);
  return e;
}

async function getStream(key) {
  const r = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
  return r.Body; // Readable (Node)
}

/** Lecture partielle d'un objet (octets start..end inclus). */
async function readRange(key, start, end) {
  const r = await s3.send(new GetObjectCommand({ Bucket, Key: key, Range: `bytes=${start}-${end}` }));
  return Buffer.from(await r.Body.transformToByteArray());
}

async function getText(key) {
  const body = await getStream(key);
  return body.transformToString('utf8');
}

async function downloadToFile(key, filePath) {
  const body = await getStream(key);
  await pipeline(body, fs.createWriteStream(filePath));
}

async function uploadFile(key, filePath, contentType = 'video/mp4') {
  const { size } = fs.statSync(filePath);
  await s3.send(
    new PutObjectCommand({ Bucket, Key: key, Body: fs.createReadStream(filePath), ContentType: contentType, ContentLength: size })
  );
  return size;
}

async function remove(key) {
  await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
}

/**
 * Règle CORS du bucket : autorise le site à envoyer (PUT) et lire (GET/HEAD) via les URL signées.
 * Backblaze B2 : la console web ne sait créer que des règles de lecture ; la règle d'envoi passe par l'API.
 * Si le bucket a déjà des règles « natives » B2 (posées depuis la console), Backblaze refuse : il faut
 * d'abord choisir « Ne partager aucun fichier » dans la console.
 */
const storageStatus = { cors: 'non vérifié', corsError: null };

async function ensureCors(origins) {
  if (!origins.length) { storageStatus.cors = 'ignoré (FRONTEND_ORIGIN vide)'; return storageStatus; }
  const wanted = [...origins].sort().join(',');
  try {
    const cur = await s3.send(new GetBucketCorsCommand({ Bucket }));
    const rule = (cur.CORSRules || []).find((r) => (r.AllowedMethods || []).includes('PUT'));
    if (rule && [...(rule.AllowedOrigins || [])].sort().join(',') === wanted) {
      storageStatus.cors = 'ok (déjà en place)'; storageStatus.corsError = null; return storageStatus;
    }
  } catch (e) { /* aucune règle S3 : on la crée */ }
  try {
    await s3.send(new PutBucketCorsCommand({
      Bucket,
      CORSConfiguration: { CORSRules: [{
        AllowedOrigins: origins,
        AllowedMethods: ['PUT', 'GET', 'HEAD'],
        AllowedHeaders: ['*'],
        ExposeHeaders: ['ETag'],
        MaxAgeSeconds: 3600,
      }] },
    }));
    storageStatus.cors = 'ok (règle créée)'; storageStatus.corsError = null;
  } catch (e) {
    storageStatus.cors = 'échec';
    // R2 : une clé « Object Read & Write » ne peut pas régler le CORS du bucket ; il se pose alors à la main
    // (Cloudflare → R2 → bucket → Settings → CORS policy), ou avec une clé « Admin Read & Write ».
    storageStatus.corsError = `${e.name || 'Erreur'}: ${String(e.message || '').slice(0, 200)}${/r2\.cloudflarestorage/.test(String(config.storage.endpoint || '')) ? ' (R2 : poser la règle CORS dans Cloudflare → R2 → bucket → Settings)' : ''}`;
  }
  return storageStatus;
}

module.exports = { storageStatus, ensureCors, readRange, presignUpload, presignDownload, head, getStream, getText, downloadToFile, uploadFile, remove };
