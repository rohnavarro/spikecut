import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAss, wordsIn } from '../src/captions.ts';
import { parsePrivmsg } from '../src/chat.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { findMoments, snapToSpeech, speechHits } from '../src/detect.ts';
import { defaults, findPeaks, isLaugh, lexiconRegex, mergePeaks, robustZ, windows, type Msg, type Peak } from '../src/fusion.ts';
import { parseLoudness } from '../src/loudness.ts';
import { videoGraph } from '../src/render.ts';
import { parseSegmentList } from '../src/watch.ts';

const MIN = 60_000;
const quietAudio = (ms: number, db = -45) => Array.from({ length: ms / 1000 }, (_, i) => ({ t: i * 1000, db: db + (i % 3) * 0.5 }));

test('a loud burst after warm-up becomes one moment', () => {
  const audio = quietAudio(6 * MIN).map((a) => (a.t >= 4 * MIN && a.t < 4 * MIN + 8000 ? { ...a, db: -8 } : a));
  const { moments } = findMoments({ audio, durationMs: 6 * MIN }, DEFAULT_CONFIG);
  assert.equal(moments.length, 1);
  const m = moments[0]!;
  assert.ok(m.startMs < 4 * MIN && m.endMs > 4 * MIN + 8000, 'the window covers the burst with pre-roll');
  assert.ok(m.endMs - m.startMs <= defaults.maxLenMs);
  assert.match(m.why.join(), /loud/);
});

test('a flat stream has no moments, and nothing fires during warm-up', () => {
  assert.equal(findMoments({ audio: quietAudio(6 * MIN), durationMs: 6 * MIN }, DEFAULT_CONFIG).moments.length, 0);
  const early = quietAudio(6 * MIN).map((a) => (a.t >= 30_000 && a.t < 40_000 ? { ...a, db: -8 } : a));
  assert.equal(findMoments({ audio: early, durationMs: 6 * MIN }, DEFAULT_CONFIG).moments.length, 0);
});

test('a wave of laughter in chat opens a peak; chat volume alone does not', () => {
  const chat: Msg[] = [];
  for (let t = 0; t < 6 * MIN; t += 2500) chat.push({ t, user: `u${t % 7}`, text: 'hello there' }); // steady background chat
  const laughs = chat.slice();
  for (let t = 4 * MIN; t < 4 * MIN + 20_000; t += 400) laughs.push({ t, user: `v${t % 13}`, text: 'hahahaha' });
  const spam = chat.slice();
  for (let t = 4 * MIN; t < 4 * MIN + 20_000; t += 400) spam.push({ t, user: `v${t % 13}`, text: 'giveaway when' });
  const peaksOf = (msgs: Msg[]) => findPeaks(windows(msgs.sort((a, b) => a.t - b.t), 0, 6 * MIN));
  const p = peaksOf(laughs);
  assert.equal(p.length, 1);
  assert.ok(p[0]!.signals.laugh!.firing);
  assert.ok(p[0]!.combo >= 2, 'volume agrees and adds to the score');
  assert.equal(peaksOf(spam).length, 0);
});

test('a short burst of laughter is enough, a single window is not', () => {
  const base: Msg[] = [];
  for (let t = 0; t < 6 * MIN; t += 2500) base.push({ t, user: `u${t % 7}`, text: 'bom dia' });
  const burst = (ms: number) => { const c = base.slice(); for (let t = 4 * MIN; t < 4 * MIN + ms; t += 500) c.push({ t, user: `v${t % 13}`, text: 'kkk' }); return findPeaks(windows(c.sort((a, b) => a.t - b.t), 0, 6 * MIN)); };
  assert.equal(burst(9_000).length, 1);
  assert.equal(burst(4_500).length, 0);
});

test('robust z ignores a quiet series and its floor', () => {
  assert.equal(robustZ(5, []), 0);
  assert.ok(robustZ(-8, [-45, -45, -45], 2) > 15);
  assert.ok(robustZ(3, [2, 2, 2, 2]) < 2, 'Poisson-like floor: 3 messages over 2 is not a spike');
});

test('nearby peaks merge into one moment', () => {
  const p = (s: number, e: number, score: number) => ({ openMs: s, startMs: s, endMs: e, peakMs: s, score, users: 0, combo: 1, wins: 1, signals: {} }) as Peak;
  const merged = mergePeaks([p(0, 30_000, 0.4), p(40_000, 70_000, 0.9), p(200_000, 230_000, 0.5)]);
  assert.equal(merged.length, 2);
  assert.deepEqual([merged[0]!.startMs, merged[0]!.endMs, merged[0]!.score], [0, 70_000, 0.9]);
});

test('laugh detection across languages', () => {
  for (const t of ['kkkkkk', 'kkk', 'HAHAHA', 'jajaja', 'lol', 'rsrsrs', '😂']) assert.ok(isLaugh(t), t);
  for (const t of ['ok', 'k', 'look', 'bookkeeper', 'hello']) assert.ok(!isLaugh(t), t);
});

test('parsers: loudness log, Twitch IRC, ffmpeg segment list', () => {
  const log = 'frame:0 pts:0 pts_time:0\nlavfi.r128.M=-120.7\nframe:1 pts:4800 pts_time:0.5\nlavfi.r128.M=-20\nframe:2 pts:9600 pts_time:1.0\nlavfi.r128.M=-inf\n';
  assert.deepEqual(parseLoudness(log), [{ t: 0, db: -45 }, { t: 1000, db: -70 }]);
  assert.deepEqual(parsePrivmsg('@badge=1 :someone!someone@someone.tmi.twitch.tv PRIVMSG #chan :hello world'), { user: 'someone', text: 'hello world' });
  assert.equal(parsePrivmsg(':tmi.twitch.tv 001 justinfan1 :Welcome'), null);
  const { entries, consumed } = parseSegmentList('000001.ts,0.000,6.000\n000002.ts,6.000,12.0');
  assert.deepEqual(entries, [{ file: '000001.ts', start: 0, end: 6 }]);
  assert.equal(consumed, 22);
});

test('captions: blocks of 3, spoken word highlighted, no punctuation or ASS injection', () => {
  const words = [['Wait', 0], ['for', 300], ['it{\\b1}!', 600], ['boom', 2000]].map(([w, s]) => ({ w: w as string, s: s as number, e: (s as number) + 250 }));
  const ass = buildAss(words);
  const lines = ass.split('\n').filter((l) => l.startsWith('Dialogue'));
  assert.equal(lines.length, 4);
  assert.match(lines[0]!, /\{\\1c&H0000E6FF[^}]*\}wait\{[^}]*\} for itb1$/);
  assert.match(lines[3]!, /0:00:02\.00,0:00:02\.40/, 'the last word lingers 150 ms');
  assert.deepEqual(wordsIn(words, 500, 3000).map((w) => [w.w, w.s]), [['it{\\b1}!', 100], ['boom', 1500]]);
});

test('spoken phrases are found across words, with word boundaries', () => {
  const words = 'well oh my god that was unholy and insane'.split(' ').map((w, i) => ({ w, s: i * 1000, e: i * 1000 + 500 }));
  assert.deepEqual(speechHits(words, lexiconRegex()), [{ t: 1000, text: 'oh my god' }, { t: 8000, text: 'insane' }]);
});

test('cuts move to sentence edges, and stay put in silence', () => {
  const say = (at: number, text: string) => text.split(' ').map((w, i) => ({ w, s: at + i * 400, e: at + i * 400 + 380 }));
  const words = [...say(18_000, 'eu tava vindo pela rua e aí do nada'), ...say(30_000, 'caiu tudo.'), ...say(38_800, 'não acredito que isso aconteceu. pois é')];
  const m = { id: 'm', startMs: 20_000, endMs: 40_000, peakMs: 31_000, score: 1, why: [] };
  assert.deepEqual([snapToSpeech(m, words).startMs, snapToSpeech(m, words).endMs], [17_850, 38_800 + 4 * 400 + 380 + 200]);
  const quiet = { ...m, startMs: 25_000, endMs: 35_000 };
  assert.deepEqual(snapToSpeech(quiet, words), quiet);
  assert.deepEqual(snapToSpeech(m, []), m);
});

test('the title is an ASS line of its own, and cannot inject tags', () => {
  const line = buildAss([], { title: 'a {\\b1}\nlong title', titleY: 768 }).split('\n').at(-2)!;
  assert.match(line, /Title,,0,0,0,,\{\\q0\\an5\\pos\(540,768\)\}a b1 long title$/);
});

test('render graph: fit keeps the whole frame, stack puts the face on top', () => {
  assert.match(videoGraph({}), /boxblur.*overlay.*\[v\]$/);
  const g = videoGraph({ layout: 'stack', webcam: { x: 0.7, y: 0, w: 0.3, h: 0.3 } }, '/t/c.ass');
  assert.match(g, /crop=iw\*0\.3:ih\*0\.3:iw\*0\.7:ih\*0.*vstack.*subtitles='\/t\/c\.ass'/);
});
