import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAss } from './captions.ts';
import type { Rect } from './config.ts';
import type { Word } from './detect.ts';
import { run } from './proc.ts';

export type RenderOptions = {
  layout?: 'fit' | 'stack';
  webcam?: Rect; // stack: shown on top
  gameplay?: Rect; // stack: shown below (default: the whole frame)
  title?: string;
  words?: Word[]; // in ms from the start of the clip
  font?: string;
};

const W = 1080, H = 1920;
const crop = (r: Rect) => `crop=iw*${r.w}:ih*${r.h}:iw*${r.x}:ih*${r.y}`;
const fill = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;

/** Height of the facecam strip in the `stack` layout: face on top (40%), action below. */
const TOP = Math.round((H * 0.4) / 2) * 2;

/** The video part of the filter graph, ending in [v]. Exported for tests. */
export function videoGraph(o: RenderOptions, ass?: string): string {
  const base = o.layout === 'stack' && o.webcam
    ? [`[0:v]split[a][b]`, `[a]${crop(o.webcam)},${fill(W, TOP)}[cam]`, `[b]${o.gameplay ? crop(o.gameplay) + ',' : ''}${fill(W, H - TOP)}[game]`, `[cam][game]vstack[base]`]
    // the whole frame, centred over a blurred copy of itself: nothing is cropped away
    : [`[0:v]split[a][b]`, `[a]${fill(W, H)},boxblur=24:2,eq=brightness=-0.12[bg]`, `[b]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg]`, `[bg][fg]overlay=(W-w)/2:(H-h)/2[base]`];
  return [...base, `[base]${ass ? `subtitles='${ass}',` : ''}setsar=1,format=yuv420p[v]`].join(';');
}

/** Cuts [startS, endS] of `input` into a 1080x1920 H.264 clip with loudness normalised to -14 LUFS (what the short-video apps target). */
export async function renderClip(input: string, startS: number, endS: number, out: string, o: RenderOptions = {}) {
  if (o.layout === 'stack' && !o.webcam) throw new Error('render.layout "stack" needs render.webcam (where the face is, in fractions of the frame)');
  const tmp = await mkdtemp(join(tmpdir(), 'spikecut-'));
  try {
    let ass: string | undefined;
    if (o.title?.trim() || o.words?.length) {
      ass = join(tmp, 'text.ass');
      await writeFile(ass, buildAss(o.words ?? [], { font: o.font, title: o.title, titleY: o.layout === 'stack' ? TOP : undefined })); // stack: title on the seam
    }
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', String(Math.max(0, startS)), '-t', String(endS - startS), '-i', input,
      '-filter_complex', `${videoGraph(o, ass)};[0:a]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]`,
      '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', '30',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out,
    ]);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
