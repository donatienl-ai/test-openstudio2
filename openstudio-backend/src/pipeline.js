'use strict';
/**
 * Traitement d'une commande vidéo :
 *   1. submit()   : envoi de la vidéo à OpusClip + création du projet
 *                   (sous-titres avec fichier fourni : pas d'OpusClip, rendu local direct)
 *   2. poll()     : vérification de secours si le webhook n'arrive pas
 *   3. finalize() : capsules → récupération des clips + logos ; sous-titres → .srt + .vtt + vidéo sous-titrée
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pipeline: streamPipeline } = require('stream/promises');
const { Readable } = require('stream');

const config = require('./config');
const mapping = require('./opusclip.config');
const orders = require('./orders');
const clients = require('./clients');
const storage = require('./storage');
const branding = require('./media/branding');
const opus = require('./opusclip/client');
const { buildProjectPayload, interpretProjectStatus, estimateCredits, shortId, capsuleDelivery } = require('./opusclip/payload');
const { isLiveOrder, liveTestGuard } = require('./opusclip/mode');
const { probeDurationSec, probeVideoSize, renderFinal, buildForceStyle, addBumpers, addHabillage } = require('./media/ffmpeg');
const { clipTranscript } = require('./social/transcript');
const { clipCues } = require('./media/clipCaptions');
const { capsuleTitle } = require('./media/keywords');
const { mp4DurationSec } = require('./media/mp4duration');
const subs = require('./media/subtitles');

const webhookUrl = () => `${config.publicBaseUrl}/api/webhooks/opusclip`;

/** Clé de stockage de la vidéo source d'une commande. */
function sourceKeyFor(order) {
  return order.type === 'capsules' ? order.options.sourceKey : order.options.videoKey;
}

// ---------------------------------------------------------------------------
// 1. SOUMISSION
// ---------------------------------------------------------------------------
async function submit(order) {
  // Sous-titres avec fichier .srt/.vtt fourni : rendu entièrement local, aucun crédit OpusClip
  if (order.type === 'subtitles' && order.options.mode === 'client_file') {
    await orders.setStatus(order.id, 'opus_done');
    return;
  }

  const key = sourceKeyFor(order);
  const h = await storage.head(key);
  if (!h.exists) throw new Error(`Vidéo source introuvable dans le stockage : ${key}`);

  // Estimation et contrôle des crédits
  // 1) en-tête MP4/MOV lu directement dans le stockage, 2) ffmpeg, 3) durée mesurée au dépôt
  let durationSec = await mp4DurationSec((a, b) => storage.readRange(key, a, b), h.size).catch((e) => {
    console.error(`[order ${shortId(order.id)}] en-tête vidéo illisible : ${e && e.message}`);
    return null;
  });
  if (!durationSec) {
    durationSec = await probeDurationSec(await storage.presignDownload(key, 'source.mp4', 'inline', 600)).catch((e) => {
      console.error(`[order ${shortId(order.id)}] ffmpeg : ${e && e.message}`);
      return null;
    });
  }
  if (!durationSec && order.options.sourceDurationSec) {
    durationSec = Number(order.options.sourceDurationSec);
    console.log(`[order ${shortId(order.id)}] durée reprise du dépôt : ${Math.round(durationSec)} s`);
  }
  console.log(`[order ${shortId(order.id)}] durée de la vidéo : ${durationSec ? Math.round(durationSec) + ' s' : 'inconnue'}`);
  const credits = estimateCredits(durationSec, config.opus.creditsPerMinute);
  const remaining = config.opus.creditBudget - (await orders.creditsUsed());
  if (config.opus.creditBudget > 0 && credits > remaining) {
    throw new Error(`Crédits insuffisants : ${credits} estimés, ${remaining} restants`);
  }

  // Mode dry run : on construit et on journalise sans rien envoyer
  // (sauf pour les clients de test listés dans OPUSCLIP_LIVE_CLIENTS)
  if (!isLiveOrder(order, config.opus)) {
    const payload = buildProjectPayload(order, '<uploadId>', mapping, webhookUrl());
    console.log(`[dry-run] commande ${shortId(order.id)} — ${credits} crédits estimés\n${JSON.stringify(payload, null, 2)}`);
    await orders.setStatus(order.id, 'dry_run', { opus_payload: JSON.stringify(payload), estimated_credits: credits });
    return;
  }

  const blocked = liveTestGuard(durationSec, config.opus);
  if (blocked) throw new Error(blocked);
  if (config.opus.dryRun) console.log(`[test réel] commande ${shortId(order.id)} envoyée à OpusClip (client de test) — ${credits} crédits estimés`);

  const { payload, projectId } = await sendToOpus(order, key, h.size);
  await orders.saveProjectId(order.id, projectId);
  await orders.recordCredits(order.id, credits, `estimation ${durationSec ? Math.round(durationSec) + ' s' : 'durée inconnue'}`);
  await orders.setProcessing(order.id, projectId, payload, credits);
}

/**
 * Crée le projet OpusClip. Par défaut, OpusClip télécharge la vidéo lui-même par un lien signé du stockage
 * (la vidéo ne passe plus par Render) ; si OpusClip refuse ce lien, on repasse par l'envoi depuis le serveur.
 * Le lien signé n'est jamais conservé : le payload enregistré porte une adresse masquée.
 */
async function sendToOpus(order, key, sizeBytes) {
  if (config.opus.sourceMode === 'url') {
    const url = await storage.presignDownload(key, 'source.mp4', 'inline', config.opus.sourceUrlTtlSec);
    const payload = buildProjectPayload(order, url, mapping, webhookUrl());
    try {
      const { projectId } = await opus.createProject(payload);
      console.log(`[order ${shortId(order.id)}] vidéo transmise à OpusClip par lien direct`);
      return { payload: { ...payload, videoUrl: `<lien signé : ${key}>` }, projectId };
    } catch (e) {
      console.warn(`[order ${shortId(order.id)}] lien direct refusé par OpusClip (${e.message}) : envoi depuis le serveur`);
    }
  }
  const uploadId = await opus.uploadVideo(await storage.getStream(key), sizeBytes);
  const payload = buildProjectPayload(order, uploadId, mapping, webhookUrl());
  const { projectId } = await opus.createProject(payload);
  return { payload, projectId };
}

// ---------------------------------------------------------------------------
// 2. VÉRIFICATION DE SECOURS (polling)
// ---------------------------------------------------------------------------
async function poll(order) {
  const ageMin = (Date.now() - new Date(order.submitted_at || order.updated_at).getTime()) / 60000;
  if (ageMin > config.opus.timeoutMin) {
    await orders.fail(order.id, `Aucun résultat OpusClip après ${Math.round(ageMin)} minutes`);
    return;
  }

  let status = 'unknown';
  try {
    status = interpretProjectStatus(await opus.getProject(order.opus_project_id));
  } catch (e) {
    console.warn(`[poll ${shortId(order.id)}] lecture du projet impossible : ${e.message}`);
  }
  if (status === 'failed') return orders.fail(order.id, 'OpusClip a signalé un échec du projet');
  if (status === 'done') return orders.markOpusDone(order.id, 'polling');

  if (status === 'unknown') {
    if (order.type === 'subtitles') {
      // Sous-titres : on n'a besoin que de la transcription
      const transcript = await opus.getTranscript(order.opus_project_id).catch(() => null);
      if (transcript) await orders.markOpusDone(order.id, 'polling-transcript');
      return;
    }
    // Capsules : terminé si le nombre de clips exportables est stable entre deux vérifications
    const clips = await opus.getExportableClips(order.opus_project_id).catch(() => []);
    const ready = clips.filter((c) => c.uriForExport);
    if (ready.length > 0 && order.poll_clip_count === ready.length) {
      await orders.markOpusDone(order.id, 'polling-stable');
    } else {
      await orders.setPollClipCount(order.id, ready.length);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. FINALISATION
// ---------------------------------------------------------------------------
async function downloadUrlToFile(url, filePath) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Téléchargement impossible (${res.status})`);
  await streamPipeline(Readable.fromWeb(res.body), fs.createWriteStream(filePath));
}

function slug(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 40);
}

/**
 * Habillage du client :
 *  - opening : visuels plein écran de l'ouverture (vertical / horizontal), déposés dans la fiche client
 *    (bloc « Habillage »), et le logo de l'entreprise, utilisé seul (centré) quand il n'y a pas de visuel ;
 *  - logos : logos incrustés dans un coin pendant la vidéo, seulement si mapping.logos.overlay est actif.
 */
async function prepareBranding(order, tmp, { requireClientLogo }) {
  const logos = [];
  const fetchFile = async (key, name) => {
    const p = path.join(tmp, `${name}${path.extname(key) || '.png'}`);
    if (!fs.existsSync(p)) await storage.downloadToFile(key, p);
    return p;
  };
  const client = order.client_id ? await clients.get(order.client_id) : null;
  const set = await branding.clientLogos(client || {}, order.options.programmeId);
  const clientLogo = order.options.clientLogoKey || set.company.key;
  const opening = {
    vertical: set.opening.vertical ? await fetchFile(set.opening.vertical, 'ouverture-verticale') : null,
    horizontal: set.opening.horizontal ? await fetchFile(set.opening.horizontal, 'ouverture-horizontale') : null,
    logo: clientLogo ? await fetchFile(clientLogo, 'logo-client') : null,
  };
  // Habillage modèle : logo du média (coin, toute la vidéo) et phrase d'appel de fin
  const media = set.media.key ? await fetchFile(set.media.key, 'logo-media') : null;
  let broadcastDate = client ? client.broadcast_date : null;
  if (client && order.options.videoId) {
    const v = await clients.getVideo(client.id, order.options.videoId).catch(() => null);
    if (v && v.broadcast_date) broadcastDate = v.broadcast_date;
  }
  const progId = set.media.programmeId;
  const cta = progId ? branding.ctaText((await branding.programmeSites())[progId], broadcastDate) : null;
  if (mapping.logos.overlay) {
    if (clientLogo) logos.push({ path: opening.logo, position: set.company.position, role: 'company' });
    if (set.media.key) logos.push({ path: await fetchFile(set.media.key, 'logo-programme'), position: set.media.position, role: 'media' });
  }
  const hasBrand = opening.vertical || opening.horizontal || opening.logo;
  if (!hasBrand && requireClientLogo && config.opus.dryRun) {
    // Tests (envoi réel ciblé) : le client de test n'a pas forcément d'habillage ; on livre sans, en le signalant.
    console.warn(`[order ${shortId(order.id)}] ni visuel d'ouverture ni logo client : ouverture sur le logo OpenMedias (mode test uniquement)`);
  } else if (!hasBrand && requireClientLogo) throw new Error("Visuel d'ouverture ou logo de l'entreprise manquant (à ajouter dans la fiche client, bloc Habillage)");
  return { logos, opening, media, cta };
}

async function finalize(order) {
  console.log(`[order ${shortId(order.id)}] finalisation : récupération des clips et habillage`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `os-${shortId(order.id)}-`));
  try {
    if (order.type === 'subtitles') await finalizeSubtitles(order, tmp);
    else await finalizeCapsules(order, tmp);
    await orders.setStatus(order.id, 'ready', { ready_at: new Date() });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Plus de date d'expiration par fichier : la conservation suit l'activité du client (src/retention.js)
const expiry = () => null;

/**
 * Répartit les extraits OpusClip (déjà classés) selon la durée cible :
 * long = au moins la cible (ou durée inconnue) → coupés exactement à la cible ;
 * short = un peu plus courts que la cible (à `toleranceSec` près), utilisés seulement en complément.
 * Les extraits plus courts encore sont écartés.
 */
function pickClipsForDuration(ranked, targetSec, toleranceSec) {
  const ms = (c) => Number(c.durationMs);
  const long = ranked.filter((c) => !Number.isFinite(ms(c)) || ms(c) >= targetSec * 1000 - 50);
  const short = ranked.filter((c) => Number.isFinite(ms(c)) && ms(c) < targetSec * 1000 - 50 && ms(c) >= (targetSec - toleranceSec) * 1000);
  return { long, short };
}

/**
 * Plan de livraison : `max` capsules de `targetSec` secondes.
 * 1. extraits assez longs (les mieux classés d'abord) ; 2. extraits plus courts à `toleranceSec` près ;
 * 3. s'il en manque encore : suite d'un extrait assez long pour contenir une capsule de plus
 *    (de targetSec à 2 × targetSec, etc.), pour que le client ait toujours son nombre de propositions.
 * @returns {{ clip, startSec: number, part: number }[]}
 */
function planCapsules(ranked, targetSec, toleranceSec, max) {
  const { long, short } = pickClipsForDuration(ranked, targetSec, toleranceSec);
  const plan = [...long, ...short].slice(0, max).map((clip) => ({ clip, startSec: 0, part: 1 }));
  for (let part = 2; plan.length < max && part <= 4; part += 1) {
    for (const clip of long) {
      if (plan.length >= max) break;
      if (Number(clip.durationMs) >= part * targetSec * 1000 - 50) plan.push({ clip, startSec: (part - 1) * targetSec, part });
    }
  }
  return plan;
}

const habillageOn = (kind) => Boolean(mapping.habillage && mapping.habillage.enabled && mapping.habillage.kinds.includes(kind));

/** Durée ajoutée par l'habillage pour ce type de livraison (0 s : l'habillage modèle se superpose à la vidéo). */
function habillageSec(kind) {
  if (habillageOn(kind)) return 0;
  const b = mapping.bumpers;
  return b && b.enabled && b.kinds.includes(kind) ? b.introSec + b.outroSec - 2 * b.fadeSec : 0;
}

/** Écran d'ouverture adapté à la vidéo : visuel de la même orientation, sinon l'autre, sinon le logo seul. */
function openingFor(opening, size) {
  const horizontal = size && size.width > size.height;
  const visual = horizontal ? opening.horizontal || opening.vertical : opening.vertical || opening.horizontal;
  if (visual) return { path: visual, full: true };
  return opening.logo ? { path: opening.logo, full: false } : null;
}

/**
 * Images de l'habillage modèle : l'ouverture prend le visuel d'ouverture (sinon le logo de l'entreprise),
 * la fin prend le logo de l'entreprise (sinon le logo OpenMedias). Les deux sont des images distinctes.
 */
function habillageImages(opening, size, omLogo) {
  const intro = openingFor(opening, size);
  return { intro: intro ? intro.path : omLogo, outro: opening.logo || omLogo };
}

async function openmediasLogo(tmp) {
  const custom = (await branding.get()).openmediasLogoKey;
  if (!custom) return branding.DEFAULT_OM_LOGO;
  const om = path.join(tmp, `logo-openmedias${path.extname(custom) || '.png'}`);
  if (!fs.existsSync(om)) await storage.downloadToFile(custom, om);
  return om;
}

const bumpersOn = (kind) => Boolean(mapping.bumpers && mapping.bumpers.enabled && mapping.bumpers.kinds.includes(kind));

/**
 * Ajoute l'ouverture et la fin à `input` et écrit `output` (un seul encodage).
 * `subtitles` : sous-titres incrustés dans la vidéo pendant ce même encodage.
 */
async function bumperRender({ input, output, brand, tmp, subtitles = null }) {
  const b = mapping.bumpers;
  const om = await openmediasLogo(tmp);
  const intro = openingFor(brand.opening, await probeVideoSize(input).catch(() => null)) || { path: om, full: false };
  await addBumpers({
    input, output, introLogo: intro.path, introFull: intro.full, outroLogo: om, subtitles,
    introSec: b.introSec, outroSec: b.outroSec, fadeSec: b.fadeSec, logoWidthRatio: b.logoWidthRatio, outroColor: b.outroColor,
  });
}

async function applyBumpers(file, kind, brand, tmp, n) {
  if (habillageOn(kind)) return applyHabillage(file, brand, tmp, n);
  if (!bumpersOn(kind)) return;
  const out = path.join(tmp, `habille-${n}.mp4`);
  await bumperRender({ input: file, output: out, brand, tmp });
  fs.renameSync(out, file);
}

/** Habillage modèle (ouverture et fin floutées, logo client, logo du média, phrase d'appel), sur place. */
async function applyHabillage(file, brand, tmp, n) {
  const h = mapping.habillage;
  const imgs = habillageImages(brand.opening, await probeVideoSize(file).catch(() => null), await openmediasLogo(tmp));
  const out = path.join(tmp, `habille-${n}.mp4`);
  await addHabillage({
    input: file, output: out, introImage: imgs.intro, outroImage: imgs.outro, mediaLogo: brand.media || null, cta: brand.cta || null,
    opts: { introSec: h.introSec, outroSec: h.outroSec, blackSec: h.blackSec },
  });
  fs.renameSync(out, file);
}

async function finalizeCapsules(order, tmp) {
  const brand = await prepareBranding(order, tmp, { requireClientLogo: true });
  const { logos } = brand;
  const all = (await opus.getExportableClips(order.opus_project_id)).filter((c) => c.uriForExport);
  if (!all.length) throw new Error("OpusClip n'a renvoyé aucun clip exportable");
  // Les meilleures propositions d'abord (score OpusClip s'il est fourni), limitées à maxClips.
  const score = (c) => Number(c.score ?? c.viralityScore ?? c.viralScore ?? NaN);
  const ranked = all.some((c) => Number.isFinite(score(c))) ? [...all].sort((a, b) => (score(b) || 0) - (score(a) || 0)) : all;
  const delivery = capsuleDelivery(order.options, mapping); // capsules : 3 vidéos ; teaser : 1
  // Durée choisie par le client, respectée à la seconde : extraits au moins aussi longs que la cible
  // (coupés ensuite exactement à la cible), puis, s'il en manque, extraits à moins de 1 s près.
  const target = Number(order.options.duration);
  // L'habillage (ouverture + fin) tient dans la durée choisie : l'extrait est raccourci d'autant
  const content = Math.max(5, target - habillageSec(delivery.kind));
  const plan = planCapsules(ranked, content, mapping.capsules.durationToleranceSec ?? 1, delivery.maxClips);
  if (!plan.length) {
    const got = all.map((c) => (Number.isFinite(c.durationMs) ? `${Math.round(c.durationMs / 1000)} s` : '?')).join(', ');
    throw new Error(`Aucun extrait OpusClip d'au moins ${content} s (reçus : ${got})`);
  }
  console.log(`[order ${shortId(order.id)}] ${all.length} clip(s) proposés par OpusClip, ${plan.length} livré(s) à ${target} s (extrait de ${content} s + habillage)${plan.length < delivery.maxClips ? ` (${delivery.maxClips} attendus : extraits trop courts)` : ''}`);
  const done = await orders.existingClipIds(order.id);
  const base = slug(mapping.programmes[order.options.programmeId]?.title);
  const fmt = order.options.format.replace(':', 'x');

  // Contexte du titre : émission et entreprise du client (le titre décrit le sujet de l'extrait)
  const titleClient = order.client_id ? await clients.get(order.client_id).catch(() => null) : null;
  const titleCtx = {
    programme: mapping.programmes[order.options.programmeId]?.title || null,
    company: (titleClient && (titleClient.company || titleClient.name)) || null,
  };
  const usedTitles = new Set();
  // Sous-titres posés par nos soins (OpusClip livre des clips sans sous-titres), seulement si demandés
  const withCaptions = order.options.captions !== false;
  const capConf = mapping.capsules.captions || {};
  const fmtKey = order.options.format;
  const capStyle = withCaptions ? buildForceStyle({
    fontName: capConf.style.fontName, primaryColour: capConf.style.primaryColour, outlineColour: capConf.style.outlineColour,
    fontSize: capConf.style.fontSize[fmtKey] || 9, outline: capConf.style.outline, marginV: capConf.style.marginV[fmtKey] || 24,
  }) : null;
  let projectTranscript; // chargée seulement si un clip ne porte pas ses mots datés
  let n = 0;
  for (const { clip, startSec, part } of plan) {
    n += 1;
    const clipId = String(clip.id || `${order.opus_project_id}-${n}`) + (part > 1 ? `#${part}` : '');
    if (done.has(clipId)) continue; // reprise après interruption

    const input = path.join(tmp, `clip-${n}.mp4`);
    const output = path.join(tmp, `final-${n}.mp4`);
    await downloadUrlToFile(clip.uriForExport, input);
    let subtitles = null;
    if (withCaptions) {
      const capOpts = { startSec, maxSec: content, maxCharsPerLine: capConf.maxCharsPerLine[fmtKey] || 30, maxCueDurationSec: capConf.maxCueDurationSec || 3 };
      let cues = clipCues(clip, capOpts);
      if (!cues.length) {
        if (projectTranscript === undefined) projectTranscript = await opus.getTranscript(order.opus_project_id).catch(() => null);
        if (projectTranscript) cues = clipCues({ timeRanges: clip.timeRanges }, { ...capOpts, transcript: projectTranscript });
      }
      if (cues.length) {
        const srtPath = path.join(tmp, `capsule-${n}.srt`);
        fs.writeFileSync(srtPath, subs.toSrt(cues), 'utf8');
        subtitles = { srtPath, forceStyle: capStyle };
      } else {
        console.warn(`[order ${shortId(order.id)}] capsule ${n} : aucune parole datée, livrée sans sous-titres`);
      }
    }
    await renderFinal({ input, output, logos, widthRatio: mapping.logos.widthRatio, marginRatio: mapping.logos.marginRatio, maxHeightRatio: mapping.logos.maxHeightRatio, maxDurationSec: content, startSec, subtitles });
    await applyBumpers(output, delivery.kind, brand, tmp, n);
    const finalSec = await probeDurationSec(output).catch(() => null);

    const fileName = delivery.kind === 'teaser'
      ? `${base}_teaser_${order.options.duration}s_${fmt}.mp4`
      : `${base}_capsule-${String(n).padStart(2, '0')}_${order.options.duration}s_${fmt}.mp4`;
    const key = `commandes/${order.id}/capsules/${fileName}`;
    const size = await storage.uploadFile(key, output);
    // Titre : les mots-clés de ce qui est dit dans la partie livrée
    const transcript = clipTranscript(clip, content, startSec) || null;
    let title = await capsuleTitle(transcript, (part === 1 && clip.title) || (delivery.kind === 'teaser' ? 'Teaser' : `Capsule ${n}`), titleCtx);
    if (usedTitles.has(title.toLowerCase())) title = `${title} (${n})`;
    usedTitles.add(title.toLowerCase());
    await orders.addDeliverable({
      orderId: order.id,
      storageKey: key,
      fileName,
      title,
      // Durée réelle du fichier livré (et non celle de l'extrait OpusClip avant coupe)
      durationMs: finalSec ? Math.round(finalSec * 1000) : Number.isFinite(clip.durationMs) ? Math.min(Math.round(clip.durationMs), content * 1000) + habillageSec(delivery.kind) * 1000 : null,
      sizeBytes: size,
      opusClipId: clipId,
      expiresAt: expiry(),
      // Texte prononcé dans la partie livrée : sert aux légendes des réseaux sociaux
      transcript,
    });
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
  }
}

async function finalizeSubtitles(order, tmp) {
  const o = order.options;
  const conf = mapping.subtitles;
  const splitOpts = { ...conf.splitting, split: o.splitLongLines, offsetMs: o.offsetMs || 0 };

  // 1. Sous-titres : fichier fourni par le client, ou transcription OpusClip
  let cues;
  if (o.mode === 'client_file') {
    const parsed = subs.parseSubtitleFile(await storage.getText(o.transcriptKey));
    if (parsed.errors.length) throw new Error(`Transcription invalide : ${parsed.errors.slice(0, 3).join(' ; ')}`);
    cues = subs.prepareCues(parsed.cues, splitOpts);
  } else {
    const transcript = await opus.getTranscript(order.opus_project_id);
    if (!transcript) {
      // Pas encore prête : on repasse en attente, le polling réessaiera
      await orders.setStatus(order.id, 'processing');
      throw Object.assign(new Error('Transcription OpusClip pas encore disponible'), { retry: true });
    }
    const raw = subs.cuesFromTranscript(transcript, { ...conf.splitting, split: o.splitLongLines, dropFillers: false });
    cues = subs.prepareCues(raw, { ...splitOpts, split: false }).map((c) => ({
      ...c,
      text: o.splitLongLines ? subs.wrapText(c.text, conf.splitting.maxCharsPerLine, conf.splitting.maxLines) : c.text,
    }));
  }
  if (!cues.length) throw new Error('Aucun sous-titre à produire');

  // Traduction (DeepL) : langue des sous-titres différente de la langue parlée ; le minutage est conservé
  if (o.subtitleLanguage && o.spokenLanguage && o.subtitleLanguage !== o.spokenLanguage) {
    const deepl = require('./translation/deepl');
    console.log(`[order ${shortId(order.id)}] traduction de ${cues.length} sous-titres (${o.spokenLanguage} → ${o.subtitleLanguage})`);
    try {
      cues = await deepl.translateCues(cues, {
        from: o.spokenLanguage, to: o.subtitleLanguage,
        wrap: (t) => subs.wrapText(t, conf.splitting.maxCharsPerLine, conf.splitting.maxLines),
      });
    } catch (e) {
      throw new Error(`Traduction des sous-titres impossible : ${e.message}`);
    }
  }

  const lang = o.subtitleLanguage;
  const base = `sous-titres_${lang}`;
  const done = await orders.existingClipIds(order.id);

  // 2. Fichiers .srt et .vtt
  const srtText = subs.toSrt(cues);
  for (const [ext, content, type] of [
    ['srt', srtText, 'application/x-subrip'],
    ['vtt', subs.toVtt(cues), 'text/vtt'],
  ]) {
    if (done.has(`file-${ext}`)) continue;
    const local = path.join(tmp, `${base}.${ext}`);
    fs.writeFileSync(local, content, 'utf8');
    const key = `commandes/${order.id}/subtitles/${base}.${ext}`;
    const size = await storage.uploadFile(key, local, `${type}; charset=utf-8`);
    await orders.addDeliverable({
      orderId: order.id, storageKey: key, fileName: `${base}.${ext}`, title: `Fichier .${ext}`,
      durationMs: null, sizeBytes: size, opusClipId: `file-${ext}`, expiresAt: expiry(),
    });
  }

  // 3. Vidéo avec sous-titres incrustés (DM Sans, blanc, contour noir, sans fond)
  if (done.has('video')) return;
  const input = path.join(tmp, 'source.mp4');
  await storage.downloadToFile(o.videoKey, input);
  const srtPath = path.join(tmp, 'render.srt');
  fs.writeFileSync(srtPath, srtText, 'utf8');
  const forceStyle = buildForceStyle({
    fontName: conf.style.fontName,
    fontSize: conf.style.sizes[o.size],
    outline: conf.style.outlines[o.outline],
    outlineColour: conf.style.outlineColour,
    primaryColour: conf.style.primaryColour,
  });
  const brand = (mapping.logos.overlay && mapping.logos.onSubtitledVideo) || bumpersOn('subtitles')
    ? await prepareBranding(order, tmp, { requireClientLogo: true }) : { logos: [], opening: {} };
  const output = path.join(tmp, 'final.mp4');
  const subtitles = { srtPath, forceStyle };
  if (bumpersOn('subtitles') && !brand.logos.length) {
    // Écran d'ouverture + sous-titres + fin en un seul encodage (vidéo entière : on évite de l'encoder deux fois)
    await bumperRender({ input, output, brand, tmp, subtitles });
  } else {
    await renderFinal({
      input, output, logos: brand.logos,
      widthRatio: mapping.logos.widthRatio, marginRatio: mapping.logos.marginRatio, maxHeightRatio: mapping.logos.maxHeightRatio,
      subtitles,
    });
    await applyBumpers(output, 'subtitles', brand, tmp, 'st');
  }
  const fileName = `video_${base}.mp4`;
  const key = `commandes/${order.id}/subtitles/${fileName}`;
  const size = await storage.uploadFile(key, output);
  await orders.addDeliverable({
    orderId: order.id, storageKey: key, fileName, title: 'Vidéo sous-titrée',
    durationMs: null, sizeBytes: size, opusClipId: 'video', expiresAt: expiry(),
    transcript: cues.map((c) => c.text || c.t || '').join(' ').replace(/\s+/g, ' ').trim().slice(0, 20000) || null,
  });
}

module.exports = { submit, poll, finalize, sourceKeyFor, pickClipsForDuration, planCapsules, openingFor, habillageImages };
