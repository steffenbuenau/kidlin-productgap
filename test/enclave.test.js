import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { seal } from '../public/shared/sealed.js';

// Stand-in for Microsoft's SKR sidecar: records the runtime data it was given.
let runtimeSeen = null;
const skr = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    runtimeSeen = JSON.parse(Buffer.from(JSON.parse(body).runtime_data, 'base64').toString());
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ token: 'header.payload.signature' }));
  });
});

let server;
let base;
let dataDir;

before(async () => {
  await new Promise((r) => skr.listen(0, '127.0.0.1', r));
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kidlin-enclave-'));
  Object.assign(process.env, {
    DATA_DIR: dataDir,
    ATTESTATION_MODE: 'skr',
    SKR_PORT: String(skr.address().port),
    REQUIRE_SEALED: '1',
  });
  const { createApp } = await import('../server.js');
  const { app } = await createApp();
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  skr.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('attestation binds the upload key and sealed uploads are opened inside', async () => {
  const att = await (await fetch(`${base}/api/attestation`)).json();
  assert.equal(att.mode, 'skr');
  assert.equal(att.token, 'header.payload.signature');
  assert.equal(runtimeSeen.keys[0].x, att.publicKey, 'the sidecar was asked to bind the upload key');

  const room = await (
    await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partyA: { name: 'A', email: 'a@example.com' }, partyB: { email: 'b@example.com' } }),
    })
  ).json();

  // An unsealed upload is refused.
  const plain = new FormData();
  plain.append('files', new Blob(['secret roadmap']), 'notes.txt');
  const r1 = await fetch(`${base}/api/rooms/${room.roomId}/files`, { method: 'POST', headers: { 'x-room-token': room.token }, body: plain });
  assert.equal(r1.status, 400);

  // A sealed one is accepted.
  const sealedBytes = await seal(new TextEncoder().encode('secret roadmap'), att.publicKey, `${room.roomId}:A:notes.txt`);
  const form = new FormData();
  form.append('files', new Blob([sealedBytes]), 'notes.txt');
  const r2 = await fetch(`${base}/api/rooms/${room.roomId}/files`, {
    method: 'POST',
    headers: { 'x-room-token': room.token, 'x-kidlin-sealed': 'v1' },
    body: form,
  });
  assert.equal(r2.status, 201);
  const { files } = await r2.json();
  assert.equal(files[0].bytes, 'secret roadmap'.length);

  // Sealed for another room: refused.
  const wrong = await seal(new TextEncoder().encode('x'), att.publicKey, `other:A:notes.txt`);
  const form3 = new FormData();
  form3.append('files', new Blob([wrong]), 'notes.txt');
  const r3 = await fetch(`${base}/api/rooms/${room.roomId}/files`, {
    method: 'POST',
    headers: { 'x-room-token': room.token, 'x-kidlin-sealed': 'v1' },
    body: form3,
  });
  assert.equal(r3.status, 400);
});

test('outbound calls outside the allowlist are refused', async () => {
  await assert.rejects(fetch('https://example.com/'), /Egress to example.com is not allowed/);
});
