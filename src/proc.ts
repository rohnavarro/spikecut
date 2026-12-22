import { spawn } from 'node:child_process';

/** Live mode turns this on: Ctrl+C reaches the whole process group, and the last clip still has to finish rendering. */
export const children = { detached: false };

/** Runs a command and resolves with its stdout; rejects with the tail of stderr when it fails. */
export function run(cmd: string, args: string[], input?: string): Promise<string> {
  return new Promise((done, fail) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: children.detached });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
    p.once('error', (e) => fail(new Error(`${cmd}: ${e.message}`)));
    p.once('close', (code) => (code === 0 ? done(out) : fail(new Error(`${cmd} exited with ${code}: ${err.trim()}`))));
    p.stdin.end(input ?? '');
  });
}

/** Duration of a media file in seconds. */
export async function duration(file: string): Promise<number> {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const d = Number(out.trim());
  if (!Number.isFinite(d)) throw new Error(`could not read the duration of ${file}`);
  return d;
}
