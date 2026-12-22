import { detectorOptions, type Config } from './config.ts';
import { findPeaks, lexiconRegex, mergePeaks, windows, wordsRegex, type Msg, type Peak } from './fusion.ts';

/** One spoken word, times in ms from the start of the video (what scripts/transcribe.py writes). */
export type Word = { w: string; s: number; e: number };

export type Moment = { id: string; startMs: number; endMs: number; peakMs: number; score: number; why: string[] };

export type Inputs = { audio: { t: number; db: number }[]; chat?: Msg[]; words?: Word[]; durationMs: number };

/** Finds lexicon words AND phrases in a word-by-word transcript, each stamped with the time of its first word. */
export function speechHits(words: Word[], lexicon: RegExp): { t: number; text: string }[] {
  let text = '';
  const starts = words.map((w) => { const at = text.length; text += w.w.trim() + ' '; return at; });
  return [...text.matchAll(lexicon)].map((m) => ({ t: words[starts.findLastIndex((at) => at <= m.index)]!.s, text: m[0] }));
}

/** Signals in, best moments out: the strongest first, at most `clips.max`, each at least `clips.minScore`. */
export function findMoments(input: Inputs, cfg: Config): { moments: Moment[]; peaks: Peak[] } {
  const words = input.words ?? [];
  const lexicon = lexiconRegex(cfg.lexicon);
  const wins = windows(input.chat ?? [], 0, input.durationMs, {
    audio: input.audio,
    speech: speechHits(words, lexicon),
    covered: words.length ? [[0, input.durationMs]] : [],
    lexicon,
    words: { laugh: wordsRegex(cfg.chatWords?.laugh), hype: wordsRegex(cfg.chatWords?.hype), ignore: wordsRegex(cfg.chatWords?.ignore) },
  });
  const peaks = mergePeaks(findPeaks(wins, detectorOptions(cfg)));
  const moments = peaks
    .map((p) => toMoment(p, input.durationMs))
    .filter((m) => m.score >= cfg.clips.minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, cfg.clips.max);
  return { moments, peaks };
}

export const SNAP_MS = 8_000; // how far a cut may move to find the edge of a sentence
const PAUSE_MS = 500; // a silence this long ends a sentence even when the transcript has no punctuation

/** Moves both cuts to the nearest sentence edge, so nobody is cut off halfway through a phrase. The reaction itself always stays in. */
export function snapToSpeech(m: Moment, words: Word[]): Moment {
  const ws = words.filter((w) => w.e > w.s).sort((a, b) => a.s - b.s);
  const starts = ws.filter((w, i) => !i || w.s - ws[i - 1]!.e >= PAUSE_MS || /[.!?…]$/.test(ws[i - 1]!.w)).map((w) => w.s);
  const ends = ws.filter((w, i) => i + 1 === ws.length || ws[i + 1]!.s - w.e >= PAUSE_MS || /[.!?…]$/.test(w.w)).map((w) => w.e);
  const nearest = (list: number[], to: number) => list.filter((t) => Math.abs(t - to) <= SNAP_MS).sort((a, b) => Math.abs(a - to) - Math.abs(b - to))[0];
  const endsHere = new Set(ends);
  // a cut that already falls in silence stays where it is
  const talking = (t: number) => ws.some((w, i) => w.s < t && (endsHere.has(w.e) ? t < w.e : t <= ws[i + 1]!.s));
  const s = talking(m.startMs) ? nearest(starts.filter((t) => t < m.peakMs), m.startMs) : undefined;
  const startMs = s === undefined ? m.startMs : Math.max(0, s - 150);
  const e = talking(m.endMs) ? nearest(ends.filter((t) => t > m.peakMs), m.endMs) : undefined;
  return { ...m, startMs, endMs: e === undefined ? m.endMs : e + 200 };
}

export const toMoment = (p: Peak, durationMs = Infinity): Moment => ({
  id: `m${Math.round(p.peakMs / 1000)}`,
  startMs: p.startMs,
  endMs: Math.min(p.endMs, durationMs),
  peakMs: p.peakMs,
  score: Math.round(p.score * 100) / 100,
  why: Object.entries(p.signals).filter(([, s]) => s.firing).map(([k, s]) => `${k} z=${s.z.toFixed(1)}`),
});
