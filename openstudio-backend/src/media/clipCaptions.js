'use strict';
/**
 * Sous-titres d'une capsule, posés par notre serveur (et non plus par OpusClip, qui livre des clips sans
 * sous-titres) : une seule couche, dans notre style, et rien du tout si le client a décoché l'option.
 *
 * Les mots viennent du clip OpusClip (`screenplay.chapters[].lines[].words[]`, temps absolus en secondes
 * dans la vidéo source) ou, à défaut, de la transcription du projet. `timeRanges` (millisecondes) donne
 * les passages de la vidéo source montés bout à bout dans le clip : on en déduit le temps de chaque mot
 * dans le clip, puis dans la partie livrée (startSec, maxSec).
 */
const subs = require('./subtitles');

/** Mots datés du clip : [{ word, start, end }] en secondes dans la vidéo source. */
function clipWords(clip) {
  const words = [];
  for (const ch of (clip && clip.screenplay && clip.screenplay.chapters) || []) {
    for (const line of ch.lines || []) {
      if (line.type && line.type !== 'verbal') continue;
      for (const w of line.words || []) {
        if (w && w.text && Array.isArray(w.tr)) words.push({ word: String(w.text), start: Number(w.tr[0]), end: Number(w.tr[1]) });
      }
    }
  }
  return words.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end));
}

/** Mots datés d'une transcription de projet OpusClip (paragraphes { words: [{ word, start, end }] }). */
function transcriptWords(paragraphs) {
  const words = [];
  for (const p of paragraphs || []) {
    for (const w of p.words || []) {
      if (w && w.word && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end))) {
        words.push({ word: String(w.word), start: Number(w.start), end: Number(w.end) });
      }
    }
  }
  return words;
}

/** Passages de la vidéo source qui composent le clip, en secondes. */
function clipRanges(clip, words) {
  const r = Array.isArray(clip && clip.timeRanges) ? clip.timeRanges : [];
  const ranges = r.map((x) => [Number(x[0]) / 1000, Number(x[1]) / 1000]).filter(([a, b]) => Number.isFinite(a) && b > a);
  if (ranges.length) return ranges;
  // Sans timeRanges : le clip commence au premier mot qu'il contient
  return words.length ? [[words[0].start, Infinity]] : [];
}

/**
 * Mots placés dans la partie livrée de la capsule (secondes depuis le début du fichier livré).
 * @param {object} clip  clip OpusClip
 * @param {Array} words  mots datés dans la vidéo source
 * @param {{ startSec?: number, maxSec?: number|null }} part
 */
function placeWords(clip, words, { startSec = 0, maxSec = null } = {}) {
  const ranges = clipRanges(clip, words);
  const placed = [];
  for (const w of words) {
    let acc = 0;
    for (const [a, b] of ranges) {
      if (w.start >= a - 0.05 && w.start < b) {
        const s = acc + Math.max(0, w.start - a) - startSec;
        const e = acc + Math.min(w.end, b) - a - startSec;
        if (s >= -0.05 && (maxSec == null || s < maxSec - 0.1)) {
          placed.push({ word: w.word, start: Math.max(0, s), end: Math.max(Math.max(0, s) + 0.05, maxSec == null ? e : Math.min(e, maxSec)) });
        }
        break;
      }
      acc += b - a;
    }
  }
  return placed.sort((x, y) => x.start - y.start);
}

/**
 * Sous-titres (cues en millisecondes) de la partie livrée d'un clip.
 * @param {object} clip
 * @param {{ startSec?: number, maxSec?: number|null, maxCharsPerLine: number, maxCueDurationSec: number, transcript?: Array }} opts
 *   transcript : transcription du projet, utilisée si le clip ne porte pas ses mots datés.
 */
function clipCues(clip, opts) {
  let words = clipWords(clip);
  if (!words.length && opts.transcript) words = transcriptWords(opts.transcript);
  const placed = placeWords(clip, words, opts);
  if (!placed.length) return [];
  return subs.cuesFromTranscript([{ words: placed }], {
    maxCharsPerLine: opts.maxCharsPerLine, maxLines: 1, maxCueDurationSec: opts.maxCueDurationSec, split: true, dropFillers: false,
  });
}

module.exports = { clipCues, clipWords, transcriptWords, placeWords };
