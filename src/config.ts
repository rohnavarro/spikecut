import { readFile } from 'node:fs/promises';
import { defaults as detectorDefaults, type Options } from './fusion.ts';

/** A crop of the source frame, in fractions of its width/height (0..1). */
export type Rect = { x: number; y: number; w: number; h: number };

export type Channel = {
  name: string; // folder name for this channel's clips
  source: string; // anything streamlink understands (a channel URL) or a local video file
  twitchChat?: string; // Twitch channel whose chat is read anonymously
  quality?: string; // streamlink quality, default "best"
};

export type Config = {
  dataDir: string;
  channels: Channel[];
  detector: Partial<Options>;
  lexicon?: string[]; // spoken reaction words (needs a transcript)
  chatWords?: { laugh?: string[]; hype?: string[]; ignore?: string[] };
  clips: { max: number; minScore: number };
  render: { layout: 'fit' | 'stack'; webcam?: Rect; gameplay?: Rect; font?: string };
  transcribe: { command?: string }; // gets an audio file, prints [{"w","s","e"}] in ms: captions for every clip
  judge: { command?: string; minScore: number };
  live: { bufferMinutes: number; segmentSeconds: number };
  publishers: { type: string; [k: string]: unknown }[];
};

export const DEFAULT_CONFIG: Config = {
  dataDir: process.env.SPIKECUT_DATA_DIR ?? 'data',
  channels: [],
  detector: {},
  clips: { max: 5, minScore: 0.3 },
  render: { layout: 'fit' },
  transcribe: {},
  judge: { minScore: 0.5 },
  live: { bufferMinutes: 20, segmentSeconds: 6 },
  publishers: [{ type: 'file', dir: 'outbox' }],
};

/** Reads a JSON config on top of the defaults (one level deep). No config.json means "all defaults"; a file asked for by name must exist. */
export async function loadConfig(asked = process.env.SPIKECUT_CONFIG): Promise<Config> {
  const path = asked ?? 'config.json';
  let raw: Partial<Config> = {};
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if (asked || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`could not read ${path}: ${(e as Error).message}`);
  }
  const c = { ...DEFAULT_CONFIG } as Record<string, unknown>;
  for (const [k, v] of Object.entries(raw)) {
    const d = c[k];
    c[k] = d && typeof d === 'object' && !Array.isArray(d) && v && typeof v === 'object' && !Array.isArray(v) ? { ...d, ...v } : v;
  }
  const cfg = c as Config;
  for (const ch of cfg.channels) if (!/^[\w.-]+$/.test(ch.name ?? '') || /^\.+$/.test(ch.name) || !ch.source) throw new Error(`channel ${JSON.stringify(ch)}: needs a "source" and a "name" made of letters, digits, _ . -`);
  return cfg;
}

export const detectorOptions = (c: Config): Options => ({ ...detectorDefaults, ...c.detector });
