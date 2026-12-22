import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './proc.ts';

/** The ffmpeg audio filter that prints momentary loudness (EBU R128, 400 ms window) for every audio frame. */
export const LOUDNESS_FILTER = (file: string) => `ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.M:direct=1:file=${file}`;

/**
 * Parses `ametadata=mode=print` output into one value per second (mean LUFS of the frames in that second).
 * Pairs look like `frame:12 pts:57600 pts_time:1.2` followed by `lavfi.r128.M=-23.4`. Silence (-inf / -120) is clamped to -70.
 */
export function parseLoudness(text: string): { t: number; db: number }[] {
  const sum = new Map<number, { s: number; n: number }>();
  let sec: number | null = null;
  for (const line of text.split('\n')) {
    const pt = line.match(/pts_time:(-?[\d.]+)/);
    if (pt) { sec = Math.floor(Number(pt[1])); continue; }
    const m = line.match(/lavfi\.r128\.M=(\S+)/);
    if (!m || sec === null || sec < 0) continue;
    const v = Number(m[1]);
    const db = Number.isFinite(v) ? Math.max(-70, v) : -70;
    const acc = sum.get(sec) ?? { s: 0, n: 0 };
    acc.s += db;
    acc.n++;
    sum.set(sec, acc);
  }
  return [...sum].sort((a, b) => a[0] - b[0]).map(([s, { s: total, n }]) => ({ t: s * 1000, db: total / n }));
}

/** Loudness per second of a media file. */
export async function loudnessOf(file: string) {
  const tmp = await mkdtemp(join(tmpdir(), 'spikecut-'));
  try {
    const log = join(tmp, 'loudness.log'); // a file, not /dev/stdout: that is not openable when stdout is a socket
    await run('ffmpeg', ['-hide_banner', '-nostats', '-loglevel', 'error', '-i', file, '-vn', '-af', LOUDNESS_FILTER(log), '-f', 'null', '-']);
    return parseLoudness(await readFile(log, 'utf8'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
