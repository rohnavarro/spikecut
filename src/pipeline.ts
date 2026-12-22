import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { wordsIn } from './captions.ts';
import type { Config } from './config.ts';
import type { Moment, Word } from './detect.ts';
import { run } from './proc.ts';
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

/** Render one moment, ask the judge (if any), publish. Captions come from `words` (source time) or from the transcriber. */
export async function processMoment(source: string, m: Moment, cfg: Config, publishers: Publisher[], opts: { channel: string; origin?: string; outDir: string; words?: Word[]; title?: string; offsetMs?: number }): Promise<Result> {
  const outDir = resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });
  const clip = join(outDir, `${m.id}.mp4`);
  const momentFile = join(outDir, `${m.id}.json`);
  await writeFile(momentFile, JSON.stringify(m, null, 2) + '\n');
  const off = opts.offsetMs ?? 0; // where `source` starts on the moment's timeline (live: the extracted buffer does not start at 0)
  const startS = (m.startMs - off) / 1000;
  const endS = (m.endMs - off) / 1000;
  const words = opts.words ? wordsIn(opts.words, m.startMs, m.endMs)
    : cfg.transcribe.command ? await transcribe(cfg.transcribe.command, source, startS, endS, join(outDir, `${m.id}.wav`)).catch((e) => { console.error(`${m.id}: no captions, ${(e as Error).message}`); return undefined; }) // a live moment cannot be captured again: better without captions than lost
    : undefined;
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
