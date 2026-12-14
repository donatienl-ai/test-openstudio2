'use strict';
/**
 * Simulation des réseaux sociaux, pour tester tout le parcours sans publier pour de vrai ni dépendre du
 * stockage : clients listés dans SOCIAL_SIMULATION_CLIENTS.
 *  - Profil Upload-Post fictif « sim-<client> » : les 5 réseaux sont connectés (comptes fictifs),
 *    une Page Facebook est choisie ; « Connecter » revient aussitôt avec succès.
 *  - Publication : acceptée, « en cours », puis publiée ~20 s plus tard (liens fictifs). Un texte qui
 *    contient « [échec] » fait échouer ce réseau, pour tester l'affichage d'une erreur.
 *  - Statistiques fictives, stables, qui grandissent avec le temps.
 *  - Au démarrage, une vidéo de démonstration (avec sa transcription) est ajoutée à l'espace du client
 *    s'il n'en a aucune : les légendes sont rédigées par Claude à partir de cette transcription.
 * Rien n'est envoyé à Upload-Post pour ces clients.
 */
const crypto = require('crypto');
const config = require('../config');

const PREFIX = 'sim-';
const isSimClient = (clientId) => config.social.simulationClients.includes(String(clientId));
const isSimName = (v) => String(v || '').startsWith(PREFIX);
const simUsername = (clientId) => `${PREFIX}${clientId}`;

// --- Faux Upload-Post (mêmes signatures que ./uploadpost) ------------------------------------------
const PAGE = { id: 'sim-page-1', name: 'Page Facebook de test (simulation)' };
const pinned = new Map(); // profil → Page choisie (réinitialisé au redémarrage : la Page par défaut reprend)

function profile(username) {
  const handle = `@test-${String(username).slice(PREFIX.length, PREFIX.length + 6)}`;
  const acc = (name) => ({ handle, display_name: `${name} (simulation)`, reauth_required: false, social_images: null });
  const page = pinned.get(username) || PAGE;
  return {
    username,
    social_accounts: { youtube: acc('YouTube'), instagram: acc('Instagram'), tiktok: acc('TikTok'), linkedin: acc('LinkedIn'), facebook: acc('Facebook') },
    selected_page_id: page.id,
    selected_page_name: page.name,
  };
}

/** request_id fictif : porte l'heure d'envoi, les réseaux et ceux qui doivent échouer. */
function requestId(platforms, failing) {
  return `${PREFIX}${Date.now()}-${platforms.join('.')}-${failing.join('.') || 'ok'}-${crypto.randomBytes(3).toString('hex')}`;
}
function parseRequest(id) {
  const m = /^sim-(\d+)-([a-z.]+)-([a-z.]+)-[0-9a-f]+$/.exec(String(id || ''));
  if (!m) return null;
  return { at: Number(m[1]), platforms: m[2].split('.'), failing: m[3] === 'ok' ? [] : m[3].split('.') };
}
const PLATFORM_FIELDS = { youtube: ['youtube_title', 'youtube_description'], instagram: ['instagram_title'], tiktok: ['tiktok_title'], linkedin: ['linkedin_description'], facebook: ['facebook_description'] };
const postUrl = (platform, id) => `https://example.com/simulation-openstudio/${platform}/${String(id).slice(-6)}`;
const DELAY_MS = 20_000;

const fake = {
  async createProfile() { return { success: true, simulated: true }; },
  async getProfile(username) { return profile(username); },
  async startOAuth(platform) {
    return { authorize_url: `${config.publicBaseUrl}/api/social/connected?connect_status=success&platform=${encodeURIComponent(platform)}`, expires_in: 900 };
  },
  async getFacebookPages() { return { pages: [{ page_id: PAGE.id, id: PAGE.id, name: PAGE.name }] }; },
  async pinFacebookPage(username, pageId) { pinned.set(username, { id: pageId, name: PAGE.name }); return { success: true }; },
  async uploadVideo(fields) {
    const platforms = [].concat(fields['platform[]'] || []);
    const failing = platforms.filter((p) => (PLATFORM_FIELDS[p] || []).some((f) => /\[échec\]/i.test(String(fields[f] || ''))));
    const id = requestId(platforms, failing);
    console.log(`[social · simulation] publication simulée (${platforms.join(', ')})${fields.scheduled_date ? ` programmée le ${fields.scheduled_date}` : ''} : rien n'est publié`);
    return { success: true, request_id: id, job_id: id };
  },
  async getStatus({ requestId: id, jobId }) {
    const r = parseRequest(id || jobId);
    if (!r) return { status: 'failed', results: [], message: 'Publication simulée introuvable' };
    if (Date.now() - r.at < DELAY_MS) return { request_id: id, status: 'in_progress', results: [] };
    return {
      request_id: id || jobId,
      status: 'completed',
      results: r.platforms.map((p) => (r.failing.includes(p)
        ? { platform: p, success: false, error: 'Échec simulé (texte contenant « [échec] »)' }
        : { platform: p, success: true, url: postUrl(p, id || jobId), post_id: `${p}-${String(id || jobId).slice(-6)}`, upload_timestamp: new Date(r.at + DELAY_MS).toISOString() })),
    };
  },
  async getPostAnalytics(id) {
    const r = parseRequest(id);
    if (!r) return { platforms: {} };
    const hours = Math.max(1, (Date.now() - r.at) / 3600_000);
    const platforms = {};
    for (const p of r.platforms.filter((x) => !r.failing.includes(x))) {
      const seed = parseInt(crypto.createHash('sha1').update(`${id}${p}`).digest('hex').slice(0, 6), 16);
      const views = Math.round((80 + (seed % 400)) * Math.log2(1 + hours));
      platforms[p] = {
        post_url: postUrl(p, id),
        platform_post_id: `${p}-${String(id).slice(-6)}`,
        post_metrics: { views, likes: Math.round(views * (0.03 + (seed % 5) / 100)), comments: Math.round(views * 0.004), shares: Math.round(views * 0.006) },
      };
    }
    return { platforms };
  },
};

/**
 * Choisit le vrai client Upload-Post ou le faux, selon l'identifiant manipulé (profil « sim-… »,
 * request_id « sim-… », champ user « sim-… »).
 */
function wrap(real) {
  const pick = (v) => (isSimName(v) ? fake : real);
  return {
    ...real,
    createProfile: (u) => pick(u).createProfile(u),
    getProfile: (u) => pick(u).getProfile(u),
    startOAuth: (platform, prof, redirect) => pick(prof).startOAuth(platform, prof, redirect),
    getFacebookPages: (prof) => pick(prof).getFacebookPages(prof),
    pinFacebookPage: (prof, pageId) => pick(prof).pinFacebookPage(prof, pageId),
    uploadVideo: (fields) => pick(fields && fields.user).uploadVideo(fields),
    getStatus: (q) => pick((q && (q.requestId || q.jobId))).getStatus(q),
    getPostAnalytics: (id, platform) => pick(id).getPostAnalytics(id, platform),
  };
}

// --- Vidéo de démonstration ------------------------------------------------------------------------
const DEMO_CLIP_ID = 'demo-reseaux-sociaux';
const DEMO_TRANSCRIPT = 'Notre entreprise accompagne les industriels dans la réduction de leurs déchets. '
  + 'En trois ans, nous avons recyclé plus de dix mille tonnes de plastique, et nous ouvrons cette année une nouvelle usine dans la région lyonnaise. '
  + 'Ce qui nous distingue, c’est la traçabilité : chaque client sait exactement ce que deviennent ses matières. '
  + 'Notre ambition, c’est que le plastique recyclé devienne la norme, pas l’exception.';

/** Ajoute une vidéo de démonstration à l'espace de chaque client simulé qui n'en a pas encore. */
async function seedDemoVideos() {
  const ids = config.social.simulationClients;
  if (!ids.length) return 0;
  const db = require('../db');
  const mapping = require('../opusclip.config');
  const programmeId = Object.keys(mapping.programmes)[0];
  let n = 0;
  for (const clientId of ids) {
    if (!/^[0-9a-f-]{36}$/i.test(clientId)) continue;
    const exists = await db.query(
      'SELECT 1 FROM deliverables d JOIN orders o ON o.id = d.order_id WHERE o.client_id = $1 AND d.opus_clip_id = $2', [clientId, DEMO_CLIP_ID]
    );
    if (exists.rowCount) continue;
    const client = await db.query('SELECT id FROM clients WHERE id = $1', [clientId]);
    if (!client.rowCount) { console.warn(`[social · simulation] client ${clientId} introuvable`); continue; }
    const orderId = crypto.randomUUID();
    const options = { kind: 'capsules', programmeId, duration: '30', format: '9:16', captions: true, videoTitle: 'Vidéo de démonstration' };
    await db.query(
      `INSERT INTO orders (id, access_token, type, status, options, client, client_id, ready_at)
       VALUES ($1, $2, 'capsules', 'ready', $3, '{}', $4, now())`,
      [orderId, crypto.randomBytes(24).toString('base64url'), JSON.stringify(options), clientId]
    );
    await db.query(
      `INSERT INTO deliverables (id, order_id, storage_key, file_name, title, duration_ms, size_bytes, opus_clip_id, expires_at, transcript)
       VALUES ($1, $2, $3, $4, $5, 30000, 0, $6, NULL, $7)`,
      [crypto.randomUUID(), orderId, `demo/${orderId}/capsule-demo.mp4`, 'capsule-demo_30s_9x16.mp4', 'Recyclage : une nouvelle usine près de Lyon', DEMO_CLIP_ID, DEMO_TRANSCRIPT]
    );
    n += 1;
    console.log(`[social · simulation] vidéo de démonstration ajoutée à l'espace du client ${clientId}`);
  }
  return n;
}

module.exports = { isSimClient, simUsername, wrap, seedDemoVideos, fake, parseRequest, DEMO_TRANSCRIPT };
