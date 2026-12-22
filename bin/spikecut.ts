#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { readChatLog } from '../src/chat.ts';
import { loadConfig } from '../src/config.ts';
import { findMoments, type Word } from '../src/detect.ts';
import { loudnessOf } from '../src/loudness.ts';
import { processMoment } from '../src/pipeline.ts';
import { duration } from '../src/proc.ts';
import { makePublishers } from '../src/publish.ts';
import { watchChannel } from '../src/watch.ts';

const HELP = `spikecut: find the moments worth clipping in a stream and cut them into vertical clips.

Usage:
  spikecut find  <video> [--chat chat.jsonl] [--words words.json]       list the moments (JSON)
  spikecut run   <video> [--chat chat.jsonl] [--words words.json] [--title "..."] [--out dir]
                                                                       find, render and publish
  spikecut watch                                                       capture the channels in the config, clip live

Options:
  --config <file>   config file (default: config.json, or $SPIKECUT_CONFIG)
  --chat <file>     chat log, one JSON per line: {"t": ms from video start, "user": "...", "text": "..."}
  --words <file>    transcript words [{"w": "word", "s": start ms, "e": end ms}] (scripts/transcribe.py):
                    captions, and spoken reactions as a detection signal
  --title <text>    title shown on top of every clip
  --out <dir>       where rendered clips go (default: <dataDir>/clips/<video name>)
`;

process.on('uncaughtException', (e) => { console.error(`spikecut: ${e.message}`); process.exit(1); });

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { config: { type: 'string' }, chat: { type: 'string' }, words: { type: 'string' }, title: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
});
const [cmd, video] = positionals;
if (values.help || !cmd) { console.log(HELP); process.exit(cmd ? 0 : 1); }

const cfg = await loadConfig(values.config);

async function detect(file: string) {
  const [durationS, audio, chat, words] = await Promise.all([
    duration(file),
    loudnessOf(file),
    values.chat ? readChatLog(values.chat) : undefined,
    values.words ? (JSON.parse(await readFile(values.words, 'utf8')) as Word[]) : undefined,
  ]);
  return { ...findMoments({ audio, chat, words, durationMs: durationS * 1000 }, cfg), words };
}

if (cmd === 'find' || cmd === 'run') {
  if (!video) { console.error(`spikecut ${cmd}: which video?`); process.exit(1); }
  const { moments, words } = await detect(video);
  if (cmd === 'find') { console.log(JSON.stringify(moments, null, 2)); process.exit(0); }
  if (!moments.length) { console.error('no moment stood out; try a longer video, a chat log, or lower detector thresholds'); process.exit(2); }
  const name = basename(video, extname(video));
  const publishers = makePublishers(cfg.publishers, cfg.dataDir);
  for (const m of moments) {
    const r = await processMoment(video, m, cfg, publishers, { channel: name, outDir: values.out ?? join(cfg.dataDir, 'clips', name), words, title: values.title });
    console.log(`${m.id}  ${(r.moment.startMs / 1000).toFixed(1)}-${(r.moment.endMs / 1000).toFixed(1)} s  score ${m.score}  [${m.why.join(', ')}]  ${r.skipped ?? r.published.join('; ')}`);
  }
} else if (cmd === 'watch') {
  if (!cfg.channels.length) { console.error('no channels in the config: copy config.example.json to config.json and add yours'); process.exit(1); }
  const stop = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => stop.abort());
  const publishers = makePublishers(cfg.publishers, cfg.dataDir);
  await Promise.all(cfg.channels.map((ch) => watchChannel(ch, cfg, publishers, stop.signal)));
} else {
  console.error(`unknown command "${cmd}"\n\n${HELP}`);
  process.exit(1);
}
