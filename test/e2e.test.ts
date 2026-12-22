import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// The minimal path, for real: synthetic video -> spikecut run -> a vertical clip in the outbox.
const dir = mkdtempSync(join(tmpdir(), 'spikecut-e2e-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const root = new URL('..', import.meta.url).pathname;
const cli = (args: string[]) => execFileSync('node', [join(root, 'bin/spikecut.ts'), ...args], { encoding: 'utf8' });

test('run: synthetic video with a loud burst ends up as one 1080x1920 clip in the outbox', () => {
  const video = join(dir, 'stream.mp4');
  execFileSync(join(root, 'scripts/synthetic.sh'), [video, '60', '40', '320x180']);
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify({ dataDir: join(dir, 'data'), detector: { warmupWindows: 4, preRollMs: 5000, postRollMs: 3000, minLenMs: 10_000 } }));

  const moments = JSON.parse(cli(['find', video, '--config', config]));
  assert.equal(moments.length, 1);
  assert.ok(moments[0].startMs <= 40_000 && moments[0].endMs >= 48_000);

  cli(['run', video, '--config', config, '--title', 'test title']);
  const outbox = join(dir, 'data', 'outbox');
  const [post] = readdirSync(outbox);
  assert.ok(post);
  const meta = JSON.parse(readFileSync(join(outbox, post, 'post.json'), 'utf8'));
  assert.equal(meta.title, 'test title');
  const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', join(outbox, post, 'video.mp4')], { encoding: 'utf8' });
  const { streams, format } = JSON.parse(probe);
  assert.deepEqual([streams[0].width, streams[0].height], [1080, 1920]);
  assert.ok(Math.abs(Number(format.duration) - (moments[0].endMs - moments[0].startMs) / 1000) < 1);
});

test('run: a judge below the threshold keeps the clip out of the outbox', () => {
  const video = join(dir, 'stream.mp4');
  const config = join(dir, 'judge.json');
  writeFileSync(config, JSON.stringify({ dataDir: join(dir, 'judged'), detector: { warmupWindows: 4 }, judge: { command: `node -e 'console.log(JSON.stringify({ score: 0.1 }))'`, minScore: 0.5 } }));
  assert.match(cli(['run', video, '--config', config]), /judge score 0\.1 < 0\.5/);
  assert.throws(() => readdirSync(join(dir, 'judged', 'outbox')));
});

test('watch: a file played in real time is buffered, cut and published once, and the buffer is cleaned up', () => {
  const video = join(dir, 'live.mp4');
  execFileSync(join(root, 'scripts/synthetic.sh'), [video, '40', '24', '320x180']);
  const config = join(dir, 'watch.json');
  writeFileSync(config, JSON.stringify({ dataDir: join(dir, 'live'), channels: [{ name: 'my-channel', source: video }], live: { segmentSeconds: 3 }, detector: { warmupWindows: 3, preRollMs: 4000, postRollMs: 2000, minLenMs: 8000 } }));
  cli(['watch', '--config', config]);
  const posts = readdirSync(join(dir, 'live', 'outbox'));
  assert.equal(posts.length, 1);
  assert.deepEqual(readdirSync(join(dir, 'live', 'live', 'my-channel')), []);
  const loud = execFileSync('sh', ['-c', 'ffmpeg -hide_banner -i "$1" -af silencedetect=n=-30dB:d=1 -f null - 2>&1', 'sh', join(dir, 'live', 'outbox', posts[0]!, 'video.mp4')], { encoding: 'utf8' });
  const { moment } = JSON.parse(readFileSync(join(dir, 'live', 'outbox', posts[0]!, 'post.json'), 'utf8'));
  const quietAgain = Number(loud.match(/silence_start: ([\d.]+)/)?.[1]);
  assert.ok(Math.abs(quietAgain - (32 - moment.startMs / 1000)) < 0.5, `the burst ends at 32 s of the stream; in the clip it ended at ${quietAgain} s of a cut starting at ${moment.startMs} ms`);
});
