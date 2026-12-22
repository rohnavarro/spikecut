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

export const toMoment = (p: Peak, durationMs = Infinity): Moment => ({
  id: `m${Math.round(p.peakMs / 1000)}`,
  startMs: p.startMs,
  endMs: Math.min(p.endMs, durationMs),
  peakMs: p.peakMs,
  score: Math.round(p.score * 100) / 100,
  why: Object.entries(p.signals).filter(([, s]) => s.firing).map(([k, s]) => `${k} z=${s.z.toFixed(1)}`),
});
