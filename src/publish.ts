import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Moment } from './detect.ts';

/** What a publisher receives: a finished vertical clip and what is known about it. */
export type Post = { video: string; title: string; channel: string; source: string; moment: Moment; createdAt: string };

/** Anything that takes a finished clip somewhere. Returns where it went (a path, a URL, an id). */
export interface Publisher {
  name: string;
  publish(post: Post): Promise<string>;
}

/**
 * The built-in publisher: an outbox folder with one folder per clip (`video.mp4` + `post.json`).
 * Point any uploader, scheduler or a human at it. Posting to social networks is deliberately not built in:
 * use the platforms' official APIs from your own publisher.
 */
export class FilePublisher implements Publisher {
  name = 'file';
  dir: string;
  constructor(dir: string) { this.dir = dir; }
  async publish(post: Post) {
    const id = `${post.createdAt.replace(/[:.]/g, '-')}_${post.channel}_${post.moment.id}`;
    const dir = resolve(this.dir, id);
    await mkdir(dir, { recursive: true });
    await copyFile(post.video, join(dir, 'video.mp4'));
    await writeFile(join(dir, 'post.json'), JSON.stringify({ ...post, video: 'video.mp4', original: basename(post.video) }, null, 2) + '\n');
    return dir;
  }
}

/** Publisher factories by `type` in the config. Add yours here. */
export const PUBLISHERS: Record<string, (opts: Record<string, unknown>, dataDir: string) => Publisher> = {
  file: (o, dataDir) => new FilePublisher(resolve(dataDir, String(o.dir ?? 'outbox'))),
};

export function makePublishers(list: { type: string; [k: string]: unknown }[], dataDir: string): Publisher[] {
  return list.map((p) => {
    const make = PUBLISHERS[p.type];
    if (!make) throw new Error(`unknown publisher type "${p.type}" (known: ${Object.keys(PUBLISHERS).join(', ')})`);
    return make(p, dataDir);
  });
}
