'use strict';
/**
 * Post-traitement ffmpeg : incrustation des logos (émission + client) et, en mode SRT client,
 * incrustation des sous-titres dans le style choisi.
 * Utilise ffmpeg-static (binaire embarqué → pas de dépendance système sur Render).
 */
const { spawn } = require('child_process');
const path = require('path');

let FFMPEG = 'ffmpeg';
try {
  FFMPEG = require('ffmpeg-static') || 'ffmpeg';
} catch {
  /* ffmpeg système en secours */
}

const FONTS_DIR = path.join(__dirname, '..', '..', 'assets', 'fonts');

function run(args, { timeoutMs = 60 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    p.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stderr });
    });
  });
}

/** Durée d'une vidéo (secondes) — fichier local ou URL HTTP(S). null si inconnue. */
async function probeDurationSec(input) {
  const { stderr, code } = await run(['-hide_banner', '-i', input], { timeoutMs: 120_000 });
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!m) {
    // Diagnostic : dernières lignes de ffmpeg (sans l'URL signée)
    console.error(`[ffmpeg] durée introuvable (binaire ${FFMPEG}, code ${code}) : ${stderr.replace(/https?:\/\/\S+/g, '<url>').trim().split('\n').slice(-3).join(' | ')}`);
    return null;
  }
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Dimensions d'affichage d'une vidéo (largeur × hauteur), rotation des vidéos de téléphone comprise.
 * null si la vidéo ne peut pas être lue.
 */
async function probeVideoSize(input) {
  const { stderr } = await run(['-hide_banner', '-i', input], { timeoutMs: 120_000 });
  const m = /Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(stderr);
  if (!m) return null;
  let width = Number(m[1]);
  let height = Number(m[2]);
  const rot = /rotat(?:e|ion of)\s*:?\s*(-?\d+(?:\.\d+)?)/i.exec(stderr);
  if (rot && Math.abs(Math.round(Number(rot[1]))) % 180 === 90) [width, height] = [height, width];
  return { width, height };
}

/** Échappement d'une valeur dans un filtergraph ffmpeg (entre apostrophes). */
function q(value) {
  return `'${String(value).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

const POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

/**
 * Position d'un logo. Plusieurs logos dans le même coin se rangent côte à côte :
 * `shift` = décalage horizontal (px) vers l'intérieur de l'image.
 */
function overlayPosition(position, marginRatio, shift = 0, marginPx = null) {
  const m = marginPx != null ? String(marginPx) : `W*${marginRatio}`;
  const left = shift ? `${m}+${shift}` : m;
  const right = shift ? `W-w-${m}-${shift}` : `W-w-${m}`;
  switch (position) {
    case 'top-right':
      return { x: right, y: m };
    case 'bottom-left':
      return { x: left, y: `H-h-${m}` };
    case 'bottom-right':
      return { x: right, y: `H-h-${m}` };
    case 'top-left':
    default:
      return { x: left, y: m };
  }
}

/**
 * Décalages des logos partageant un coin. L'ordre de la liste = ordre de gauche à droite
 * (entreprise puis média) : à droite, le dernier logo est collé au bord.
 */
function cornerShifts(logos, logoWidth, gapPx = null) {
  // logoWidth : largeur commune, ou largeur de chaque logo (liste)
  const widths = Array.isArray(logoWidth) ? logoWidth : logos.map(() => logoWidth);
  const gap = gapPx != null ? gapPx : Math.round(Math.max(...widths, 0) * 0.2);
  const byCorner = {};
  logos.forEach((l, i) => { const pos = POSITIONS.includes(l.position) ? l.position : 'top-left'; (byCorner[pos] = byCorner[pos] || []).push(i); });
  const shifts = new Array(logos.length).fill(0);
  for (const [pos, idx] of Object.entries(byCorner)) {
    const right = pos.endsWith('right');
    // Décalage = largeurs des logos placés avant lui depuis le bord + écarts
    const order = right ? [...idx].reverse() : idx;
    let acc = 0;
    order.forEach((i) => { shifts[i] = acc; acc += widths[i] + gap; });
  }
  return shifts;
}

/**
 * Construit le filtergraph (fonction pure, testée).
 * Chaque logo (image fixe) est redimensionné UNE fois à partir de la largeur de la vidéo, puis
 * superposé et maintenu jusqu'à la dernière image (eof_action=repeat). L'ancien appariement image
 * par image (scale2ref) s'arrêtait après la première image du logo : la vidéo perdait son image.
 * @param {object} p
 * @param {Array<{position: string}>} p.logos  logos dans l'ordre des entrées 1, 2…
 * @param {number} p.widthRatio
 * @param {number} p.marginRatio
 * @param {null|{srtPath: string, forceStyle: string}} p.subtitles
 * @param {number} [p.videoWidth]  largeur d'affichage de la vidéo source (obligatoire s'il y a des logos)
 * @returns {{filter: string, outLabel: string}}
 */
function buildFilterGraph({ logos, widthRatio, marginRatio, maxHeightRatio = null, subtitles, videoWidth, videoHeight = null }) {
  const parts = [];
  let current = '0:v';
  if (logos.length && !(videoWidth > 0)) throw new Error('Largeur de la vidéo inconnue : impossible de placer les logos');
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  // Taille de référence : le petit côté de l'image. Une vidéo horizontale a donc les mêmes logos (en pixels)
  // qu'une verticale de même définition, au lieu de logos 1,8 fois plus gros. Hauteur plafonnée (maxHeightRatio).
  const ref = videoHeight > 0 ? Math.min(videoWidth, videoHeight) : videoWidth;
  const boxW = even(ref * widthRatio);
  const boxH = videoHeight > 0 && maxHeightRatio ? even(ref * maxHeightRatio) : null;
  const dims = logos.map((l) => {
    if (!boxH) return { w: boxW, scale: `scale=${boxW}:-1` };
    if (l.width > 0 && l.height > 0) {
      const k = Math.min(boxW / l.width, boxH / l.height);
      const w = even(l.width * k); const h = even(l.height * k);
      return { w, scale: `scale=${w}:${h}` };
    }
    return { w: boxW, scale: `scale=${boxW}:${boxH}:force_original_aspect_ratio=decrease` };
  });
  const marginPx = videoHeight > 0 ? Math.round(ref * marginRatio) : null;
  const shifts = cornerShifts(logos, dims.map((d) => d.w), boxH ? Math.round(boxH * 0.3) : null);
  logos.forEach((logo, i) => {
    const inIdx = i + 1;
    const l = `lg${inIdx}`;
    const out = `v${inIdx}`;
    parts.push(`[${inIdx}:v]${dims[i].scale},format=rgba[${l}]`);
    const { x, y } = overlayPosition(logo.position, marginRatio, shifts[i], marginPx);
    parts.push(`[${current}][${l}]overlay=x=${x}:y=${y}:eof_action=repeat:format=auto[${out}]`);
    current = out;
  });
  if (subtitles) {
    parts.push(
      `[${current}]subtitles=filename=${q(subtitles.srtPath)}:fontsdir=${q(FONTS_DIR)}:force_style=${q(subtitles.forceStyle)}[vsub]`
    );
    current = 'vsub';
  }
  if (!parts.length) {
    parts.push('[0:v]null[vout]');
    current = 'vout';
  }
  return { filter: parts.join(';'), outLabel: current };
}

/** Style ASS pour libass à partir des choix du client. */
function buildForceStyle({ fontName, fontSize, outline, outlineColour, primaryColour, marginV = 24 }) {
  return [
    `FontName=${fontName}`,
    `FontSize=${fontSize}`,
    `PrimaryColour=${primaryColour}`,
    `OutlineColour=${outlineColour}`,
    `BorderStyle=1`,
    `Outline=${outline}`,
    `Shadow=0`,
    `Alignment=2`,
    `MarginV=${marginV}`,
  ].join(',');
}

/**
 * Applique logos (+ sous-titres éventuels) et ré-encode en H.264.
 * @param {object} p
 * @param {string} p.input
 * @param {string} p.output
 * @param {Array<{path: string, position: string}>} p.logos
 * @param {number} p.widthRatio
 * @param {number} p.marginRatio
 * @param {null|{srtPath: string, forceStyle: string}} [p.subtitles]
 * @param {number} [p.maxDurationSec]  coupe la vidéo à cette durée exacte (fondu sonore de fin)
 */
async function renderFinal({ input, output, logos, widthRatio, marginRatio, maxHeightRatio = null, subtitles = null, maxDurationSec = null, startSec = 0 }) {
  const size = logos.length ? await probeVideoSize(input) : null;
  if (logos.length && !size) throw new Error('Vidéo illisible : dimensions introuvables');
  // Dimensions de chaque logo : pour le ramener dans son cadre et les ranger côte à côte sans trou
  const sized = await Promise.all(logos.map(async (l) => ({ ...l, ...((await probeVideoSize(l.path).catch(() => null)) || {}) })));
  const { filter, outLabel } = buildFilterGraph({ logos: sized, widthRatio, marginRatio, maxHeightRatio, subtitles, videoWidth: size && size.width, videoHeight: size && size.height });
  // Mémoire limitée sur Render (512 Mo en offre gratuite) : peu de threads et une petite anticipation x264.
  const args = ['-hide_banner', '-y', '-filter_complex_threads', '1', ...(startSec > 0 ? ['-ss', String(startSec)] : []), '-i', input];
  for (const l of logos) args.push('-i', l.path);
  args.push(
    '-filter_complex', filter,
    '-map', `[${outLabel}]`,
    '-map', '0:a?',
    ...(maxDurationSec ? ['-t', String(maxDurationSec), '-af', `afade=t=out:st=${Math.max(0, maxDurationSec - 0.3).toFixed(2)}:d=0.3`] : []),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-threads', '2',
    '-x264-params', 'rc-lookahead=10',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '160k',
    '-movflags', '+faststart',
    output
  );
  const { code, stderr } = await run(args);
  if (code !== 0) throw new Error(`ffmpeg a échoué (code ${code}) : ${stderr.slice(-1500)}`);
}

/** La vidéo a-t-elle une piste son ? */
async function hasAudio(input) {
  const { stderr } = await run(['-hide_banner', '-i', input], { timeoutMs: 120_000 });
  return /Stream #[^\n]*Audio:/.test(stderr);
}

/**
 * Filtergraph de l'habillage d'ouverture et de fin (fonction pure, testée).
 * Entrées : 0 = vidéo, 1 = première image de la vidéo (PNG bouclé sur introSec), 2 = logo d'ouverture, 3 = logo de fin.
 * Ouverture : logo sur la première image floutée, couleurs d'origine (ni assombrie ni fondu au noir).
 * Fin : fondu vers un fond uni (bleu nuit OpenMedias) avec le logo de fin, sans fondu au noir.
 */
function buildBumperGraph({ width, height, mainSec, introSec, outroSec, fadeSec, logoWidthRatio, logoHeightRatio = 0.25, introFull = false, mainFilter = '', fps = 30, audio, outroColor = '#24244A' }) {
  const W = width - (width % 2);
  const H = height - (height % 2);
  // Logo centré : largeur rapportée au petit côté de l'image, hauteur plafonnée (vidéos horizontales)
  const lw = Math.max(2, Math.round((Math.min(W, H) * logoWidthRatio) / 2) * 2);
  const lh = Math.max(2, Math.round((Math.min(W, H) * logoHeightRatio) / 2) * 2);
  const blur = Math.max(4, Math.round(Math.min(W, H) / 30));
  const norm = `scale=${W}:${H},setsar=1,fps=${fps},format=yuv420p,settb=AVTB`;
  const color = /^#[0-9a-f]{6}$/i.test(outroColor) ? outroColor.replace('#', '0x') : '0x24244A';
  const xfade1 = (introSec - fadeSec).toFixed(3);
  const xfade2 = (introSec + mainSec - 2 * fadeSec).toFixed(3);
  const total = introSec + mainSec + outroSec - 2 * fadeSec;
  const parts = [
    // mainFilter : traitement de la vidéo elle-même (ex. sous-titres incrustés), dans le même encodage
    `[0:v]${mainFilter ? `${mainFilter},` : ''}${norm}[main]`,
    // Première image fournie en PNG bouclé (et non extraite ici avec loop=-1, qui bloquait ffmpeg 7.0.2 dès le départ)
    `[1:v]scale=${W}:${H},boxblur=${blur}:2,trim=duration=${introSec},${norm}[ibg]`,
    // Visuel plein écran (fond transparent) : ramené à la taille de l'image sans déformation ; sinon logo centré
    introFull ? `[2:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,format=rgba[ilogo]` : `[2:v]scale=${lw}:${lh}:force_original_aspect_ratio=decrease,format=rgba[ilogo]`,
    `[ibg][ilogo]overlay=x=(W-w)/2:y=(H-h)/2:eof_action=repeat:shortest=1,format=yuv420p[intro]`,
    `color=c=${color}:s=${W}x${H}:r=${fps}:d=${outroSec},${norm}[obg]`,
    `[3:v]scale=${lw}:${lh}:force_original_aspect_ratio=decrease,format=rgba[ologo]`,
    `[obg][ologo]overlay=x=(W-w)/2:y=(H-h)/2:eof_action=repeat:shortest=1,format=yuv420p[outro]`,
    `[intro][main]xfade=transition=fade:duration=${fadeSec}:offset=${xfade1}[x1]`,
    `[x1][outro]xfade=transition=fade:duration=${fadeSec}:offset=${xfade2}[vout]`,
  ];
  if (audio) {
    const delay = Math.round((introSec - fadeSec) * 1000);
    const end = introSec - fadeSec + mainSec;
    parts.push(`[0:a]aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=${fadeSec},afade=t=out:st=${Math.max(0, mainSec - fadeSec).toFixed(3)}:d=${fadeSec},adelay=${delay}:all=1,apad,atrim=0:${total.toFixed(3)}[aout]`);
    void end;
  }
  return { filter: parts.join(';'), video: 'vout', audio: audio ? 'aout' : null, totalSec: total };
}

/**
 * Ajoute l'ouverture (logo de l'entreprise sur l'image floutée de la vidéo) et la fin (logo OpenMedias
 * blanc sur le bleu nuit OpenMedias), enchaînées en fondu. La vidéo garde sa durée : l'ensemble dure introSec + vidéo + outroSec - 2 × fondu.
 */
async function addBumpers({ input, output, introLogo, outroLogo, introSec = 2, outroSec = 2, fadeSec = 0.5, logoWidthRatio = 0.4, outroColor, introFull = false, subtitles = null }) {
  const mainFilter = subtitles ? `subtitles=filename=${q(subtitles.srtPath)}:fontsdir=${q(FONTS_DIR)}:force_style=${q(subtitles.forceStyle)}` : '';
  const [size, mainSec, audio] = await Promise.all([probeVideoSize(input), probeDurationSec(input), hasAudio(input)]);
  if (!size || !mainSec) throw new Error('Vidéo illisible : habillage impossible');
  const g = buildBumperGraph({ width: size.width, height: size.height, mainSec: Math.max(fadeSec * 2 + 0.1, mainSec - 0.05), introSec, outroSec, fadeSec, logoWidthRatio, audio, outroColor, introFull, mainFilter });
  // Première image de la vidéo, en PNG : fond flouté de l'ouverture
  const first = `${output}.premiere-image.png`;
  const fr = await run(['-hide_banner', '-y', '-i', input, '-frames:v', '1', first], { timeoutMs: 120_000 });
  if (fr.code !== 0 || !require('fs').existsSync(first)) throw new Error(`habillage : première image illisible (code ${fr.code})`);
  const args = ['-hide_banner', '-y', '-filter_complex_threads', '1',
    '-i', input, '-loop', '1', '-framerate', '30', '-t', String(introSec), '-i', first, '-loop', '1', '-i', introLogo, '-loop', '1', '-i', outroLogo,
    '-filter_complex', g.filter, '-map', `[${g.video}]`];
  if (g.audio) args.push('-map', `[${g.audio}]`);
  args.push('-t', g.totalSec.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-x264-params', 'rc-lookahead=10', '-crf', '20', '-pix_fmt', 'yuv420p',
    ...(g.audio ? ['-c:a', 'aac', '-b:a', '160k'] : []), '-movflags', '+faststart', output);
  const { code, stderr } = await run(args);
  require('fs').rmSync(first, { force: true });
  if (code !== 0) throw new Error(`habillage ffmpeg échoué (code ${code}) : ${stderr.slice(-1500)}`);
  return { totalSec: g.totalSec };
}

/**
 * Habillage « modèle OpenMedias » (filtergraph, fonction pure, testée) — capsules et teaser :
 *  - ouverture : les premières secondes de la vidéo elle-même, floutées (elles défilent, avec le son), le visuel
 *    d'ouverture (ou à défaut le logo de l'entreprise) apparaît en fondu, centré, puis passage rapide à l'image nette ;
 *  - fin : retour au flou sur les dernières secondes, logo de fin (entreprise, à défaut OpenMedias) + phrase d'appel
 *    (sous-titre ASS), son en fondu, puis fondu au noir ;
 *  - logo du média en haut à droite pendant toute la vidéo.
 * Ouverture et fin ont chacune leur image : elles ne se superposent jamais. Les deux sont contenues dans un cadre
 * centré, proportionnel au petit côté de la vidéo (jamais en plein écran).
 * L'habillage se superpose à la vidéo : la durée reste celle de l'extrait.
 * Entrées : 0 = vidéo, 1 = image d'ouverture, 2 = image de fin, 3 = logo du média (facultatif) ; images bouclées.
 */
function buildHabillageGraph({ width, height, durationSec, introSec = 1.5, outroSec = 2, transSec = 0.3, logoFadeSec = 0.4, blackSec = 0.5,
  introWidthRatio = 0.6, introHeightRatio = 0.6, outroWidthRatio = 0.6, outroHeightRatio = 0.3, clientCenterY = 0.47,
  media = false, mediaWidthRatio = 0.16, mediaHeightRatio = 0.1, mediaMarginRatio = 0.04, ctaAss = null, audio = true }) {
  const W = width - (width % 2);
  const H = height - (height % 2);
  const D = durationSec;
  // Vidéo courte : ouverture et fin raccourcies pour garder au moins 40 % de vidéo nette
  const room = Math.max(0, D * 0.6);
  const k = introSec + outroSec > room ? room / (introSec + outroSec) : 1;
  const I = +(introSec * k).toFixed(3);
  const O = +(outroSec * k).toFixed(3);
  const outStart = +(D - O).toFixed(3);
  const S = Math.min(W, H);
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const blur = Math.max(4, Math.round(S / 120));
  const f = (n) => Number(n).toFixed(3);
  const parts = [
    `[0:v]scale=${W}:${H},setsar=1,format=yuv420p,split=2[base][bs]`,
    // Flou calculé sur une image réduite (rapide), puis remis à la taille
    `[bs]scale=${even(W / 4)}:${even(H / 4)},boxblur=${blur}:2,scale=${W}:${H},format=rgba,split=2[bi][bo]`,
    `[bi]fade=t=out:st=${f(I - transSec)}:d=${f(transSec)}:alpha=1[bia]`,
    `[bo]fade=t=in:st=${f(outStart)}:d=${f(transSec)}:alpha=1[boa]`,
    `[base][bia]overlay=0:0:format=auto[v1]`,
    `[v1][boa]overlay=0:0:format=auto[v2]`,
    // Image d'ouverture et image de fin : chacune dans son cadre centré (taille raisonnable, proportions gardées)
    `[1:v]scale=${even(S * introWidthRatio)}:${even(S * introHeightRatio)}:force_original_aspect_ratio=decrease,format=rgba[l1]`,
    `[2:v]scale=${even(S * outroWidthRatio)}:${even(S * outroHeightRatio)}:force_original_aspect_ratio=decrease,format=rgba[l2]`,
    `[l1]fade=t=in:st=0:d=${f(logoFadeSec)}:alpha=1,fade=t=out:st=${f(I - transSec)}:d=${f(transSec)}:alpha=1[l1a]`,
    `[l2]fade=t=in:st=${f(outStart)}:d=${f(logoFadeSec)}:alpha=1[l2a]`,
  ];
  const pos = `x=(W-w)/2:y=H*${clientCenterY}-h/2`;
  // L'image d'ouverture est coupée après l'ouverture, l'image de fin n'apparaît qu'à la fin : aucune superposition
  parts.push(`[v2][l1a]overlay=${pos}:enable='lt(t,${f(I)})':shortest=1:format=auto[v3]`, `[v3][l2a]overlay=${pos}:enable='gte(t,${f(outStart)})':shortest=1:format=auto[v4]`);
  let cur = 'v4';
  if (media) {
    const m = Math.round(S * mediaMarginRatio);
    parts.push(`[3:v]scale=${even(S * mediaWidthRatio)}:${even(S * mediaHeightRatio)}:force_original_aspect_ratio=decrease,format=rgba[ml]`,
      `[${cur}][ml]overlay=x=W-w-${m}:y=${m}:shortest=1:format=auto[v5]`);
    cur = 'v5';
  }
  if (ctaAss) {
    parts.push(`[${cur}]subtitles=filename=${q(ctaAss)}:fontsdir=${q(FONTS_DIR)}[v6]`);
    cur = 'v6';
  }
  parts.push(`[${cur}]fade=t=out:st=${f(D - blackSec)}:d=${f(blackSec)},format=yuv420p[vout]`);
  if (audio) parts.push(`[0:a]aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.2,afade=t=out:st=${f(outStart)}:d=${f(O)}[aout]`);
  return { filter: parts.join(';'), video: 'vout', audio: audio ? 'aout' : null, introSec: I, outroSec: O, outroStart: outStart };
}

/** Fichier ASS de la phrase d'appel : centrée sous le logo, blanche, pendant la fin, en fondu. */
function ctaAssFile({ width, height, text, startSec, endSec, centerY = 0.64, fontName = 'DM Sans' }) {
  const S = Math.min(width, height);
  const t = (sec) => { const cs = Math.max(0, Math.round(sec * 100)); const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s2 = Math.floor(cs / 100) % 60; return `${h}:${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };
  const clean = String(text || '').replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
  const margin = Math.round(width * 0.1);
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${width}`, `PlayResY: ${height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: CTA,${fontName},${Math.round(S * 0.036)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,0,${Math.max(1, Math.round(S / 540))},5,${margin},${margin},0,1`, '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,${t(startSec)},${t(endSec)},CTA,,0,0,0,,{\\an5\\pos(${Math.round(width / 2)},${Math.round(height * centerY)})\\fad(400,0)}${clean}`, ''].join('\n');
}

/** Applique l'habillage modèle à une vidéo déjà coupée à sa durée finale (un encodage). */
async function addHabillage({ input, output, introImage, outroImage, mediaLogo = null, cta = null, opts = {} }) {
  const [size, D, audio] = await Promise.all([probeVideoSize(input), probeDurationSec(input), hasAudio(input)]);
  if (!size || !D) throw new Error('Vidéo illisible : habillage impossible');
  const W = size.width - (size.width % 2), H = size.height - (size.height % 2);
  const g0 = buildHabillageGraph({ width: W, height: H, durationSec: D, media: Boolean(mediaLogo), audio, ...opts });
  let assPath = null;
  if (cta) {
    assPath = `${output}.appel.ass`;
    require('fs').writeFileSync(assPath, ctaAssFile({ width: W, height: H, text: cta, startSec: g0.outroStart + 0.2, endSec: D }), 'utf8');
  }
  const g = assPath ? buildHabillageGraph({ width: W, height: H, durationSec: D, media: Boolean(mediaLogo), audio, ctaAss: assPath, ...opts }) : g0;
  const args = ['-hide_banner', '-y', '-filter_complex_threads', '1', '-i', input, '-loop', '1', '-i', introImage, '-loop', '1', '-i', outroImage || introImage];
  if (mediaLogo) args.push('-loop', '1', '-i', mediaLogo);
  args.push('-filter_complex', g.filter, '-map', `[${g.video}]`);
  if (g.audio) args.push('-map', `[${g.audio}]`);
  args.push('-t', D.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-x264-params', 'rc-lookahead=10', '-crf', '20', '-pix_fmt', 'yuv420p',
    ...(g.audio ? ['-c:a', 'aac', '-b:a', '160k'] : []), '-movflags', '+faststart', output);
  const { code, stderr } = await run(args);
  if (assPath) require('fs').rmSync(assPath, { force: true });
  if (code !== 0) throw new Error(`habillage ffmpeg échoué (code ${code}) : ${stderr.slice(-1500)}`);
  return { durationSec: D, introSec: g.introSec, outroSec: g.outroSec };
}

module.exports = { buildHabillageGraph, ctaAssFile, addHabillage, probeDurationSec, probeVideoSize, buildFilterGraph, buildForceStyle, renderFinal, buildBumperGraph, addBumpers, cornerShifts, POSITIONS, FONTS_DIR, FFMPEG_PATH: FFMPEG };
