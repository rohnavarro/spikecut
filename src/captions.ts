import type { Word } from './detect.ts';

const HIGHLIGHT = '&H0000E6FF'; // ASS colours are &HAABBGGRR: this is #FFE600
const WHITE = '&H00FFFFFF';
const POP = String.raw`{\fscx86\fscy86\t(0,80,\fscx108\fscy108)\t(80,170,\fscx100\fscy100)}`; // a block pops in: 86% -> 108% -> 100%
const TAIL = 150; // a word stays at most 150 ms after it ends: no text on screen during silence
const GAP = 350; // a pause this long starts a new block
const PER_BLOCK = 3; // short blocks read faster on a phone than full sentences

const stamp = (ms: number) => {
  const cs = Math.max(0, Math.round(ms / 10));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

/**
 * Subtitle track (.ass) for a 1080x1920 clip: word-by-word captions in blocks of up to 3, the spoken word in yellow,
 * and an optional title in a black box that stays up the whole time. `words` are in ms from the start of the clip.
 */
export function buildAss(words: Word[], o: { font?: string; title?: string; titleY?: number } = {}): string {
  const font = (o.font ?? 'DejaVu Sans').replace(/[,\n]/g, ' ');
  const ws = words
    .map((x) => ({ w: x.w.replace(/[{}\\]/g, '').replace(/[^\p{L}\p{N}\s'-]/gu, '').trim().toLowerCase(), s: x.s, e: x.e }))
    .filter((x) => x.w && x.e > x.s && x.s >= 0);
  const blocks: (typeof ws)[] = [];
  let cur: typeof ws = [];
  for (const x of ws) {
    if (cur.length && (cur.length >= PER_BLOCK || x.s - cur.at(-1)!.e >= GAP)) { blocks.push(cur); cur = []; }
    cur.push(x);
  }
  if (cur.length) blocks.push(cur);
  const lines: string[] = [];
  const title = o.title?.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
  if (title) lines.push(`Dialogue: 1,0:00:00.00,9:59:59.00,Title,,0,0,0,,{\\q0\\an5\\pos(540,${o.titleY ?? 300})}${title}`);
  blocks.forEach((blk, bi) => {
    const next = blocks[bi + 1]?.[0]?.s ?? Infinity;
    blk.forEach((x, j) => {
      // each word lasts until the next one starts, but never more than TAIL after it ends
      const end = j + 1 < blk.length ? Math.min(blk[j + 1]!.s, x.e + TAIL) : Math.min(x.e + TAIL, next);
      const text = blk.map((y, k) => (k === j ? `{\\1c${HIGHLIGHT}\\fscx114\\fscy114}${y.w}{\\1c${WHITE}\\fscx100\\fscy100}` : y.w)).join(' ');
      const fx = (j === 0 ? POP : '') + (j + 1 === blk.length ? '{\\fad(0,90)}' : '');
      lines.push(`Dialogue: 0,${stamp(x.s)},${stamp(end)},Default,,0,0,0,,${fx}${text}`);
    });
  });
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${font},88,${WHITE},${WHITE},&H00000000,&H90000000,-1,0,0,0,100,100,0,0,1,6,3,2,60,60,440,1
Style: Title,${font},60,${WHITE},${WHITE},&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,22,0,5,90,90,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}

/** Words that fall inside [fromMs, toMs] of the source, shifted to clip time. */
export const wordsIn = (words: Word[], fromMs: number, toMs: number): Word[] =>
  words.filter((w) => w.s >= fromMs && w.e <= toMs).map((w) => ({ w: w.w, s: w.s - fromMs, e: w.e - fromMs }));
