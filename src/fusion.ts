/**
 * Signal fusion: turns chat, loudness and speech into "something just happened" peaks.
 *
 * Everything is counted in 5 s windows and compared with the stream's own recent past (robust z-score),
 * so a big channel and a tiny one are judged by the same rules.
 */
export type Msg = { t: number; user: string; text?: string }; // t = ms from the start of the video
/** Per 5 s window. `loud` and `hits` are null when there is no audio / transcript covering the window. */
export type Win = { t: number; msgs: number; users: number; laugh: number; hype: number; loud: number | null; hits: number | null };
export type Extra = {
  audio?: { t: number; db: number }[]; // loudness per second (LUFS)
  speech?: { t: number; text: string }[]; // transcript words or segments (t = start)
  covered?: [number, number][]; // time ranges that were transcribed
  lexicon?: RegExp; // spoken reaction words
  words?: { laugh?: RegExp; hype?: RegExp; ignore?: RegExp }; // extra chat vocabulary on top of the defaults
};
export type Sig = { value: number; avg: number; z: number; firing: boolean };
export type Peak = { openMs: number; startMs: number; endMs: number; peakMs: number; score: number; users: number; combo: number; wins: number; signals: Record<string, Sig> };

const escape = (w: string) => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = (alt: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?![\\p{L}\\p{N}])`, 'iu');

/** Laughter in chat, in a few languages: "kkk", "hahaha", "jajaja", "rsrs", "lol", "lmao", common laugh emotes. */
const LAUGH = /k{3,}|(?:ha){3,}|(?:ja){3,}|(?:rs){2,}|\blol\b|\blmao\b|\brofl\b|omegalul|\blul\b|kekw|😂|🤣/iu;
export const isLaugh = (text: string) => LAUGH.test(text);

/** "Something awesome happened" chat words. Only opens a peak when `hype` is on. */
export const HYPE = WORD('wow+|omg+|gg+|pog+|poggers|clutch|insane|no way|let+s go+|clap|vamo+s?|caramba|absurdo|insano');
/** Chat noise that is never a moment: greetings, subs, thanks, one-word poll answers. Wins over HYPE. */
export const NOISE = /subscribed|resub|gifted|^\W*\d+\W*$|(?<![\p{L}\p{N}])(?:hi+|hello|hey+|thanks?|thank you|ty|oi+|ol[aá]|salve|obrigad[oa])(?![\p{L}\p{N}])|^\W*(?:yes|no|y|n|sim|n[aã]o)\W*$/iu;

/** A list of words/phrases as one case-insensitive "any of these" regex; undefined for an empty list. */
export const wordsRegex = (words: unknown): RegExp | undefined => {
  const w = Array.isArray(words) ? words.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(escape) : [];
  return w.length ? WORD(w.join('|')) : undefined;
};

/** Words a streamer says when something just happened. Override with `lexicon` in the config. */
export const DEFAULT_LEXICON = ['oh my god', 'no way', 'what the', 'are you kidding', 'let\'s go', 'holy', 'insane', 'clutch', 'look at this', 'i can\'t believe'];
export const lexiconRegex = (words: string[] = DEFAULT_LEXICON) => new RegExp(wordsRegex(words)?.source ?? '(?!)', 'giu');

export const defaults = {
  windowMs: 5_000,
  historyWindows: 720, // 60 min of baseline: "how this stream usually is"
  warmupWindows: 24, // no detection in the first 2 min
  ratio: 3, // to open, a count must be at least 3x the average, so 13 over a baseline of 10 never counts
  minMsgs: 6, // absolute floors, so a dead chat cannot "spike"
  minUsers: 3,
  minLaugh: 5,
  hype: 0, // 1 = chat hype words can open a peak
  minHype: 5,
  volumeOpens: 0, // 1 = a jump in chat volume can open a peak by itself (otherwise it only reinforces another signal)
  laughOnly: 0, // 1 = only laughter opens a peak; everything else just adds to one
  minLaughBars: 2, // a laugh peak needs this many consecutive windows above average: one lone window is noise, but the best scares and deaths are short bursts
  laughBarMin: 3,
  minLaughShare: 0.3, // laughing messages / all messages in the window: works for small and big chats alike
  minHits: 2,
  minLoudDb: -40,
  comboBonus: 0.15, // per extra signal that agrees
  sustainBonus: 0.04, // per window the peak stays open beyond the 2nd (max 4): a long wave beats a one-window spike
  preRollMs: 20_000, // the setup matters as much as the reaction
  postRollMs: 10_000,
  minLenMs: 20_000,
  maxLenMs: 75_000,
};
export type Options = typeof defaults;

/** Counts per window from `fromMs` to (excluding) `toMs`. */
export function windows(msgs: Msg[], fromMs: number, toMs: number, extra: Extra = {}, size = defaults.windowMs): Win[] {
  const start = Math.floor(fromMs / size) * size;
  const n = Math.max(0, Math.ceil((toMs - start) / size));
  const idx = (t: number) => Math.floor((t - start) / size);
  const users: Set<string>[] = Array.from({ length: n }, () => new Set());
  const counts = new Array<number>(n).fill(0);
  const laugh = new Array<number>(n).fill(0);
  const hype = new Array<number>(n).fill(0);
  const w = extra.words ?? {};
  for (const m of msgs) {
    const i = idx(m.t);
    if (i < 0 || i >= n) continue;
    counts[i]!++;
    users[i]!.add(m.user);
    if (!m.text) continue;
    if (isLaugh(m.text) || w.laugh?.test(m.text)) laugh[i]!++;
    else if ((HYPE.test(m.text) || w.hype?.test(m.text)) && !NOISE.test(m.text) && !w.ignore?.test(m.text)) hype[i]!++;
  }
  const loudSum = new Array<number>(n).fill(0);
  const loudN = new Array<number>(n).fill(0);
  for (const a of extra.audio ?? []) {
    const i = idx(a.t);
    if (i < 0 || i >= n) continue;
    loudSum[i]! += a.db;
    loudN[i]!++;
  }
  const hits = new Array<number>(n).fill(0);
  const covered = new Array<boolean>(n).fill(false);
  for (const [a, b] of extra.covered ?? []) for (let i = Math.max(0, idx(a)); i < n && start + i * size < b; i++) covered[i] = true;
  for (const s of extra.speech ?? []) {
    const i = idx(s.t);
    if (i < 0 || i >= n || !extra.lexicon) continue;
    hits[i]! += (s.text.match(extra.lexicon) ?? []).length;
  }
  return counts.map((msgs, i) => ({
    t: start + i * size, msgs, users: users[i]!.size, laugh: laugh[i]!, hype: hype[i]!,
    loud: loudN[i]! ? loudSum[i]! / loudN[i]! : null,
    hits: covered[i] ? hits[i]! : null,
  }));
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Robust z-score: median/MAD with a floor on sigma, so tiny differences in a quiet series never give a huge z. */
export function robustZ(x: number, history: number[], floor?: number): number {
  if (!history.length) return 0;
  const med = median(history);
  const mad = median(history.map((h) => Math.abs(h - med)));
  return (x - med) / Math.max(1.4826 * mad, floor ?? Math.sqrt(Math.max(med, 1)));
}

type Series = {
  name: string;
  pick: (w: Win) => number | null;
  open: number; // z to open a peak
  keep: number; // z to keep it open (hysteresis)
  floor?: number;
  gate: (w: Win, avg: number, opening: boolean, o: Options) => boolean;
  supporting?: boolean; // never opens a peak alone, only adds to one another signal opened
};
const SERIES: Series[] = [
  // chat volume alone was a poor predictor in practice (lots of hype trains and giveaways): it only reinforces
  { name: 'volume', pick: (w) => w.msgs, open: 5, keep: 2, supporting: true, gate: (w, avg, op, o) => w.msgs >= o.minMsgs && w.users >= o.minUsers && (!op || w.msgs >= o.ratio * Math.max(avg, 1)) },
  { name: 'laugh', pick: (w) => w.laugh, open: 5, keep: 2, gate: (w, avg, op, o) => w.laugh >= o.minLaugh && w.laugh >= o.minLaughShare * w.msgs && w.users >= o.minUsers && (!op || w.laugh >= o.ratio * Math.max(avg, 1)) },
  { name: 'hype', pick: (w) => w.hype, open: 5, keep: 2, gate: (w, avg, op, o) => o.hype > 0 && w.hype >= o.minHype && w.users >= o.minUsers && (!op || w.hype >= o.ratio * Math.max(avg, 1)) },
  { name: 'loud', pick: (w) => w.loud, open: 4, keep: 2, floor: 2, gate: (w, _a, _op, o) => (w.loud ?? -99) >= o.minLoudDb }, // 2 dB sigma floor: z 4 = 8 dB above the usual level
  { name: 'speech', pick: (w) => w.hits, open: 3, keep: 2, gate: (w, avg, op, o) => (w.hits ?? 0) >= o.minHits && (!op || (w.hits ?? 0) >= o.ratio * Math.max(avg, 1)) },
];

const isSupporting = (s: Series, o: Options) => (o.laughOnly > 0 && s.name !== 'laugh') || (!!s.supporting && !(s.name === 'volume' && o.volumeOpens > 0));

/** Peaks with hysteresis. Each signal fires on its own gate; the score is the strongest signal (z/10, max 1) plus a bonus per extra agreeing signal. */
export function findPeaks(wins: Win[], o: Options = defaults): Peak[] {
  const hist = (i: number, pick: Series['pick']) =>
    wins.slice(Math.max(0, i - o.historyWindows), i).map(pick).filter((v): v is number => v !== null);
  const evalAt = (i: number, opening: boolean) => {
    const w = wins[i]!;
    const signals: Record<string, Sig> = {};
    let best = 0;
    let n = 0;
    for (const s of SERIES) {
      const v = s.pick(w);
      if (v === null) continue;
      const h = hist(i, s.pick);
      const z = robustZ(v, h, s.floor);
      const avg = h.reduce((a, b) => a + b, 0) / Math.max(1, h.length);
      let firing = i >= o.warmupWindows && z >= (opening ? s.open : s.keep) && s.gate(w, avg, opening, o);
      if (firing && opening && s.name === 'laugh') {
        let run = 0, top = 0;
        for (const x of wins.slice(Math.max(0, i - 2), i + 3)) { run = x.laugh > avg && x.laugh >= o.laughBarMin ? run + 1 : 0; top = Math.max(top, run); }
        firing = top >= o.minLaughBars;
      }
      signals[s.name] = { value: v, avg, z, firing };
      if (firing && !isSupporting(s, o)) { n++; best = Math.max(best, Math.min(1, z / 10)); }
    }
    // supporting signals count only when a primary signal already fired
    for (const s of SERIES) {
      const sg = signals[s.name];
      if (!isSupporting(s, o) || !sg) continue;
      if (n > 0 && sg.firing) n++;
      else sg.firing = false;
    }
    return { signals, n, score: n ? Math.min(1, best + o.comboBonus * (n - 1)) : 0 };
  };

  const peaks: Peak[] = [];
  let cur: { first: number; last: number; best: ReturnType<typeof evalAt>; bestI: number } | null = null;
  let dips = 0;
  const close = () => {
    if (!cur) return;
    const w = wins[cur.bestI]!;
    let start = wins[cur.first]!.t - o.preRollMs;
    let end = wins[cur.last]!.t + o.windowMs + o.postRollMs;
    if (end - start < o.minLenMs) { const pad = (o.minLenMs - (end - start)) / 2; start -= pad; end += pad; }
    if (end - start > o.maxLenMs) { start = Math.max(start, w.t - o.maxLenMs / 2); end = Math.min(end, start + o.maxLenMs); }
    peaks.push({ openMs: wins[cur.first]!.t, startMs: Math.max(0, start), endMs: end, peakMs: w.t + o.windowMs / 2, score: Math.min(1, cur.best.score + o.sustainBonus * Math.min(4, Math.max(0, cur.last - cur.first - 1))), users: w.users, combo: cur.best.n, wins: cur.last - cur.first + 1, signals: cur.best.signals });
    cur = null;
    dips = 0;
  };
  for (let i = 0; i < wins.length; i++) {
    if (!cur) {
      const e = evalAt(i, true);
      if (e.n) cur = { first: i, last: i, best: e, bestI: i };
    } else {
      const e = evalAt(i, false);
      if (e.n) {
        cur.last = i;
        dips = 0;
        if (e.score > cur.best.score) { cur.best = e; cur.bestI = i; }
      } else if (++dips > 1) close(); // one quiet window is a breath, two end the moment
    }
  }
  close();
  return peaks;
}

export const MERGE_GAP_MS = 15_000; // peaks this close are the same stretch of play (two failed attempts in a row)
export const MERGE_MAX_SPAN_MS = 150_000; // a chain of peaks stops merging here, so one moment never grows into minutes

/** Peaks covering the same stretch become one moment with the union window and the best score. Input sorted by time. */
export function mergePeaks(peaks: Peak[]): Peak[] {
  const out: Peak[] = [];
  for (const p of peaks) {
    const last = out.at(-1);
    if (last && p.startMs <= last.endMs + MERGE_GAP_MS && Math.max(last.endMs, p.endMs) - last.startMs <= MERGE_MAX_SPAN_MS) {
      const best = p.score > last.score ? p : last;
      out[out.length - 1] = { ...best, openMs: last.openMs, startMs: last.startMs, endMs: Math.max(last.endMs, p.endMs) };
    } else out.push(p);
  }
  return out;
}
