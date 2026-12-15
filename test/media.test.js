import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}

// Stub model server: answers transcription and vision calls and records them.
const seen = { transcriptions: 0, frames: 0, audioType: '' };
const stub = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/audio/transcriptions')) {
      seen.transcriptions++;
      seen.audioType = /audio\/mpeg/.test(Buffer.concat(chunks).toString('latin1')) ? 'audio/mpeg' : 'other';
      return res.end(JSON.stringify({ text: 'Here we export the report to CSV.' }));
    }
    const json = JSON.parse(Buffer.concat(chunks).toString());
    const img = json.messages[0].content.find?.((c) => c.type === 'image_url');
    if (img && img.image_url.url.startsWith('data:image/jpeg;base64,')) seen.frames++;
    res.end(JSON.stringify({ choices: [{ message: { content: 'A settings screen with an export button.' } }] }));
  });
});

let dir;
before(async () => {
  await new Promise((r) => stub.listen(0, r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
  process.env.LLM_MODEL = 'stub-model';
  process.env.TRANSCRIBE_MODEL = 'stub-whisper';
  process.env.VISION_MODEL = 'stub-vision';
  process.env.FRAME_EVERY_SEC = '1';
  process.env.MAX_FRAMES = '2';
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kidlin-media-'));
});

after(async () => {
  stub.close();
  await fs.rm(dir, { recursive: true, force: true });
});

test('a screen recording becomes a transcript and screen descriptions', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const video = path.join(dir, 'demo.mp4');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-shortest', '-pix_fmt', 'yuv420p', video,
  ]);
  const { mediaText } = await import('../lib/extract.js');
  const before = new Set(await fs.readdir(os.tmpdir()));
  const out = await mediaText('demo.mp4', 'video/mp4', await fs.readFile(video));

  assert.equal(seen.transcriptions, 1);
  assert.equal(seen.audioType, 'audio/mpeg');
  assert.equal(seen.frames, 2);
  assert.match(out.parts.join('\n'), /Recording transcript[\s\S]*export the report to CSV/);
  assert.match(out.parts.join('\n'), /Recording screens[\s\S]*\[about 1s\] A settings screen/);
  assert.deepEqual(out.notes, []);

  // The temporary ffmpeg folder is gone.
  const leftover = (await fs.readdir(os.tmpdir())).filter((f) => f.startsWith('kpg-') && !before.has(f));
  assert.deepEqual(leftover, []);
});
