// Video and audio handling with ffmpeg. A screen recording becomes two kinds of
// text: a transcript of its audio track, and short descriptions of keyframes
// made by a vision model. Decrypted media sits in a private temp folder only for
// the few seconds ffmpeg needs it, and is overwritten and removed afterwards.

import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

let ffmpegChecked = null;

export function hasFfmpeg() {
  if (ffmpegChecked === null) {
    ffmpegChecked = new Promise((resolve) => {
      const p = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
      p.on('error', () => resolve(false));
      p.on('exit', (code) => resolve(code === 0));
    });
  }
  return ffmpegChecked;
}

function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.slice(0, 300)}`))));
  });
}

async function shredDir(dir) {
  for (const f of await readdir(dir).catch(() => [])) {
    const p = path.join(dir, f);
    const { size } = await stat(p).catch(() => ({ size: 0 }));
    if (size) await writeFile(p, Buffer.alloc(size)).catch(() => {});
  }
  await rm(dir, { recursive: true, force: true });
}

// Returns { audio: Buffer|null, frames: [{ at: seconds, jpeg: Buffer }] }.
export async function splitMedia(name, buffer, { frameEverySec = 20, maxFrames = 12, wantFrames = true } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kpg-'));
  try {
    const ext = (name.toLowerCase().match(/\.[a-z0-9]+$/) || ['.bin'])[0];
    const input = path.join(dir, `in${ext}`);
    await writeFile(input, buffer, { mode: 0o600 });

    let audio = null;
    try {
      await run(['-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k', path.join(dir, 'audio.mp3')]);
      audio = await readFile(path.join(dir, 'audio.mp3'));
    } catch {
      audio = null; // no audio track
    }

    const frames = [];
    if (wantFrames) {
      try {
        await run([
          '-i', input, '-vf', `fps=1/${frameEverySec},scale='min(1280,iw)':-2`,
          '-frames:v', String(maxFrames), '-q:v', '4', path.join(dir, 'f%03d.jpg'),
        ]);
        const files = (await readdir(dir)).filter((f) => /^f\d+\.jpg$/.test(f)).sort();
        for (const [i, f] of files.entries()) frames.push({ at: i * frameEverySec, jpeg: await readFile(path.join(dir, f)) });
      } catch {
        // audio-only file
      }
    }
    return { audio, frames };
  } finally {
    await shredDir(dir);
  }
}
