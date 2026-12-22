import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { wordsIn } from './captions.ts';
import type { Config } from './config.ts';
import { SNAP_MS, snapToSpeech, type Moment, type Word } from './detect.ts';
import { duration, run } from './proc.ts';
import type { Publisher } from './publish.ts';
import { renderClip } from './render.ts';

export type Verdict = { score: number; title?: string };

/**
 * Optional judge: any command that gets `<clip.mp4> <moment.json>` as arguments and prints JSON like
 * `{"score": 0.8, "title": "short teaser"}`. Use it to plug in a vision model, a classifier or a human queue.
 */
export async function judge(command: string, clip: string, momentFile: string): Promise<Verdict> {
  const out = await run('sh', ['-c', `${command} "$@"`, 'judge', clip, momentFile]);
  const json = out.match(/\{[\s\S]*\}\s*$/)?.[0];
  if (!json) throw new Error(`judge printed no JSON: ${out.slice(-200)}`);
  const v = JSON.parse(json) as Partial<Verdict>;
  if (typeof v.score !== 'number' || !Number.isFinite(v.score)) throw new Error('judge JSON has no numeric "score"');
  return { score: v.score, title: typeof v.title === 'string' ? v.title : undefined };
}

/**
 * Optional transcriber: any command that gets an audio file as argument and prints `[{"w": "word", "s": ms, "e": ms}]`
 * (scripts/transcribe.py does). It only hears the chosen moment, never the whole stream: hours of speech recognition saved.
 */
export async function transcribe(command: string, source: string, startS: number, endS: number, tmp: string): Promise<Word[]> {
  try {
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, startS)), '-t', String(endS - startS), '-i', source, '-vn', '-ac', '1', '-ar', '16000', tmp]);
    const out = await run('sh', ['-c', `${command} "$@"`, 'transcribe', tmp]);
    const words: unknown = JSON.parse(out);
    if (!Array.isArray(words)) throw new Error('transcriber did not print a JSON list');
    return words.filter((w): w is Word => typeof w?.w === 'string' && Number.isFinite(w.s) && Number.isFinite(w.e));
  } finally {
    await rm(tmp, { force: true });
  }
}

export type Result = { moment: Moment; clip: string; verdict?: Verdict; published: string[]; skipped?: string };

/** Move the cuts to sentence edges, render, ask the judge (if any), publish. Captions come from `words` (source time) or from the transcriber. */
export async function processMoment(source: string, found: Moment, cfg: Config, publishers: Publisher[], opts: { channel: string; origin?: string; outDir: string; words?: Word[]; title?: string; offsetMs?: number }): Promise<Result> {
  const outDir = resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });
  const off = opts.offsetMs ?? 0; // where `source` starts on the moment's timeline (live: the extracted buffer does not start at 0)
  // hear a little more than the cut on both sides, to know where the sentences begin and end
  const from = Math.max(off, found.startMs - SNAP_MS);
  const to = Math.min(off + (await duration(source)) * 1000, found.endMs + SNAP_MS);
  const heard = opts.words
    ?? (cfg.transcribe.command
      ? await transcribe(cfg.transcribe.command, source, (from - off) / 1000, (to - off) / 1000, join(outDir, `${found.id}.wav`))
        .then((ws) => ws.map((w) => ({ w: w.w, s: w.s + from, e: w.e + from })))
        .catch((e) => { console.error(`${found.id}: no captions, ${(e as Error).message}`); return undefined; }) // a live moment cannot be captured again: better without captions than lost
      : undefined);
  const m = heard ? snapToSpeech(found, heard.filter((w) => w.s >= from && w.e <= to)) : found;
  const words = heard && wordsIn(heard, m.startMs, m.endMs);
  const startS = (m.startMs - off) / 1000;
  const endS = (m.endMs - off) / 1000;
  const clip = join(outDir, `${m.id}.mp4`);
  const momentFile = join(outDir, `${m.id}.json`);
  await writeFile(momentFile, JSON.stringify(m, null, 2) + '\n');
  let title = opts.title;
  let verdict: Verdict | undefined;
  const render = () => renderClip(source, startS, endS, clip, { ...cfg.render, title, words });
  await render();
  if (cfg.judge.command) {
    verdict = await judge(cfg.judge.command, clip, momentFile);
    if (verdict.score < cfg.judge.minScore) return { moment: m, clip, verdict, published: [], skipped: `judge score ${verdict.score} < ${cfg.judge.minScore}` };
    if (verdict.title && !title) { title = verdict.title; await render(); }
  }
  const post = { video: clip, title: title ?? '', channel: opts.channel, source: opts.origin ?? source, moment: m, createdAt: new Date().toISOString() };
  const published: string[] = [];
  for (const p of publishers) published.push(`${p.name}: ${await p.publish(post)}`);
  return { moment: m, clip, verdict, published };
}
