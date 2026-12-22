import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { watchTwitchChat } from './chat.ts';
import { detectorOptions, type Channel, type Config } from './config.ts';
import { SNAP_MS, toMoment } from './detect.ts';
import { findPeaks, MERGE_GAP_MS, mergePeaks, windows, wordsRegex, type Msg } from './fusion.ts';
import { LOUDNESS_FILTER, parseLoudness } from './loudness.ts';
import { processMoment } from './pipeline.ts';
import { children, run } from './proc.ts';
import type { Publisher } from './publish.ts';

export type Segment = { file: string; start: number; end: number };

/** Complete lines of an ffmpeg `-segment_list_type csv` file (`name,start,end`). A partial last line is left for the next read. */
export function parseSegmentList(text: string): { entries: Segment[]; consumed: number } {
  const consumed = text.lastIndexOf('\n') + 1;
  const entries: Segment[] = [];
  for (const line of text.slice(0, consumed).split('\n')) {
    const [file, start, end] = line.trim().split(',');
    if (!file || !Number.isFinite(Number(start)) || !Number.isFinite(Number(end)) || start === '' || end === '') continue;
    entries.push({ file, start: Number(start), end: Number(end) });
  }
  return { entries, consumed };
}

const exited = (c: ChildProcess) => new Promise<string>((done) => {
  c.once('error', (e) => done(`error: ${e.message}`));
  c.once('close', (code) => done(`exit ${code}`));
});

const TICK_MS = 10_000;
const log = (ch: Channel, msg: string) => console.log(`${new Date().toISOString()} [${ch.name}] ${msg}`);

/**
 * One capture session: source -> ffmpeg (rolling buffer of stream-copied segments + loudness log), chat in memory,
 * detection every 10 s on the last hour. A moment is cut as soon as it is over. Returns why the session ended.
 */
export async function captureOnce(ch: Channel, cfg: Config, publishers: Publisher[], stop: AbortSignal): Promise<string> {
  const isFile = existsSync(ch.source);
  const dir = resolve(cfg.dataDir, 'live', ch.name, new Date().toISOString().replace(/[:.]/g, '-'));
  await mkdir(join(dir, 'seg'), { recursive: true });
  const ffArgs = [
    '-hide_banner', '-loglevel', 'warning', '-fflags', '+genpts+discardcorrupt',
    ...(isFile ? ['-re', '-i', ch.source] : ['-i', 'pipe:0']), '-copyts', '-start_at_zero',
    '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-f', 'segment', '-segment_time', String(cfg.live.segmentSeconds), '-segment_format', 'mpegts',
    '-segment_list', join(dir, 'segments.csv'), '-segment_list_type', 'csv', '-segment_list_flags', '+live', join(dir, 'seg', '%06d.ts'),
    '-map', '0:a:0', '-af', LOUDNESS_FILTER(join(dir, 'loudness.log')), '-f', 'null', '-',
  ];
  const ff = spawn('ffmpeg', ffArgs, { stdio: [isFile ? 'ignore' : 'pipe', 'ignore', 'inherit'], detached: children.detached });
  const ffGone = exited(ff);
  let src: ChildProcess | null = null;
  if (!isFile) {
    // streamlink waits for the channel to go live and then streams to stdout
    src = spawn('streamlink', ['--stdout', '--loglevel', 'warning', '--retry-streams', '30', ch.source, ch.quality ?? 'best'], { stdio: ['ignore', 'pipe', 'inherit'], detached: children.detached });
    ff.stdin!.on('error', () => {}); // EPIPE when ffmpeg dies first
    src.stdout!.pipe(ff.stdin!);
  }
  const srcGone = src ? exited(src) : new Promise<string>(() => {});
  let t0 = Date.now();
  src?.stdout!.once('data', () => (t0 = Date.now())); // video time starts at the first byte, not while waiting for the channel to go live
  log(ch, `capturing ${ch.source} into ${dir}`);

  const chat: Msg[] = [];
  const chatStop = new AbortController();
  stop.addEventListener('abort', () => chatStop.abort(), { once: true });
  if (ch.twitchChat) watchTwitchChat(ch.twitchChat, (m) => chat.push({ t: Date.now() - t0, user: m.user, text: m.text }), (s) => log(ch, s), chatStop.signal);

  const o = detectorOptions(cfg);
  const extra = {
    words: { laugh: wordsRegex(cfg.chatWords?.laugh), hype: wordsRegex(cfg.chatWords?.hype), ignore: wordsRegex(cfg.chatWords?.ignore) },
  };
  const segs: Segment[] = [];
  const audio: { t: number; db: number }[] = [];
  const done: { from: number; to: number }[] = []; // what was already cut
  const off = { seg: 0, loud: 0 };
  let loudTail = '';

  const tick = async (final: boolean) => {
    const segText = await readFile(join(dir, 'segments.csv'), 'utf8').catch(() => '');
    const s = parseSegmentList(segText.slice(off.seg));
    off.seg += s.consumed;
    segs.push(...s.entries);
    const loudText = await readFile(join(dir, 'loudness.log'), 'utf8').catch(() => '');
    const chunk = loudTail + loudText.slice(off.loud);
    off.loud = loudText.length;
    const cut = chunk.lastIndexOf('\nframe:'); // keep the last (maybe partial) frame for the next read
    const ready = final || cut < 0 ? chunk : chunk.slice(0, cut);
    loudTail = final || cut < 0 ? '' : chunk.slice(cut);
    for (const a of parseLoudness(ready)) { if (audio.at(-1)?.t === a.t) audio.pop(); audio.push(a); }

    const nowMs = (segs.at(-1)?.end ?? 0) * 1000; // only what is already on disk can be cut
    const fromMs = Math.max(0, nowMs - o.historyWindows * o.windowMs - o.maxLenMs);
    const keepAfter = nowMs - cfg.live.bufferMinutes * 60_000;
    while (chat.length && chat[0]!.t < Math.min(fromMs, keepAfter)) chat.shift();
    while (audio.length && audio[0]!.t < fromMs) audio.shift();
    const peaks = mergePeaks(findPeaks(windows(chat, fromMs, nowMs, { ...extra, audio }), o));
    for (const p of peaks) {
      // wait until no later peak could still merge into this one
      const over = p.endMs + MERGE_GAP_MS + o.preRollMs <= nowMs;
      if (done.some((d) => p.peakMs >= d.from && p.peakMs <= d.to) || (!final && !over) || p.score < cfg.clips.minScore || p.startMs < keepAfter) continue;
      done.push({ from: p.startMs, to: p.endMs });
      const m = { ...toMoment(p, nowMs), id: `${ch.name}-${Math.round(p.peakMs / 1000)}` };
      const parts = segs.filter((x) => x.end * 1000 > m.startMs - SNAP_MS && x.start * 1000 < m.endMs + SNAP_MS); // room to move the cut to a sentence edge
      if (!parts.length) continue;
      const list = join(dir, `${m.id}.txt`);
      const raw = join(dir, `${m.id}.raw.mp4`);
      await writeFile(list, parts.map((x) => `file '${join(dir, 'seg', x.file)}'`).join('\n'));
      try {
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', raw]);
        const r = await processMoment(raw, m, cfg, publishers, { channel: ch.name, origin: ch.source, outDir: join(cfg.dataDir, 'clips', ch.name), offsetMs: parts[0]!.start * 1000 });
        log(ch, `moment ${m.id} score ${m.score} (${m.why.join(', ')}) -> ${r.skipped ?? r.published.join('; ')}`);
      } catch (e) {
        log(ch, `moment ${m.id} failed: ${(e as Error).message}`);
      } finally {
        await rm(raw, { force: true });
        await rm(list, { force: true });
      }
    }
    // rolling buffer: drop segments older than bufferMinutes
    while (segs.length && segs[0]!.end * 1000 < keepAfter) await unlink(join(dir, 'seg', segs.shift()!.file)).catch(() => {});
  };

  let reason = '';
  const ended = Promise.race([srcGone.then((w) => `source ${w}`), ffGone.then((w) => `ffmpeg ${w}`)]);
  while (!reason) {
    const r = await Promise.race([ended, sleep(TICK_MS, '', { signal: stop }).catch(() => '')]);
    if (r) reason = r;
    else if (stop.aborted) reason = 'stopped';
    await tick(false).catch((e) => log(ch, `detection failed: ${(e as Error).message}`));
  }
  src?.kill('SIGTERM');
  if (ff.stdin) ff.stdin.end();
  else ff.kill('SIGTERM');
  await Promise.race([ffGone, sleep(5_000, undefined, { ref: false }).then(() => ff.kill('SIGKILL'))]);
  chatStop.abort();
  await tick(true).catch((e) => log(ch, `detection failed: ${(e as Error).message}`));
  await rm(dir, { recursive: true, force: true }); // the buffer is only a buffer: clips already live in clips/ and the outbox
  log(ch, `session ended: ${reason}`);
  return reason;
}

/** Keeps one channel captured until `stop`. A local file plays once; a live channel is retried with backoff. */
export async function watchChannel(ch: Channel, cfg: Config, publishers: Publisher[], stop: AbortSignal) {
  children.detached = true;
  let backoff = 5_000;
  while (!stop.aborted) {
    const started = Date.now();
    await captureOnce(ch, cfg, publishers, stop).catch((e) => log(ch, `capture failed: ${(e as Error).message}`));
    if (existsSync(ch.source)) return;
    backoff = Date.now() - started > 60_000 ? 5_000 : Math.min(backoff * 2, 120_000);
    await sleep(backoff, undefined, { signal: stop }).catch(() => {});
  }
}
