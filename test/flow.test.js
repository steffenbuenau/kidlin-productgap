import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kidlin-test-'));
process.env.DATA_DIR = dataDir;

// Stub of an OpenAI-compatible model server, to check the two-stage flow.
const calls = [];
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = JSON.parse(body);
    calls.push(json);
    const isExtract = Boolean(json.response_format);
    const content = isExtract
      ? JSON.stringify({ features: [{ area: 'Reporting', feature: 'Dashboards', description: 'Shows KPIs', evidence: 'shown' }] })
      : '## Executive summary\n\nAcme Corp and Product B overlap in reporting. Contact ceo@acme.com.';
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});

let server;
let base;
let createApp;

before(async () => {
  await new Promise((r) => stub.listen(0, r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
  process.env.LLM_MODEL = 'stub-model';
  ({ createApp } = await import('../server.js'));
  const { app } = await createApp();
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  stub.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const call = async (p, { method = 'GET', token, body, form } = {}) => {
  const headers = {};
  if (token) headers['x-room-token'] = token;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: form || (body ? JSON.stringify(body) : undefined) });
  return { status: res.status, json: await res.json() };
};

const fileForm = (name, text, type = 'text/plain') => {
  const f = new FormData();
  f.append('files', new Blob([text], { type }), name);
  return f;
};

const waitDone = async (id, token) => {
  for (let i = 0; i < 50; i++) {
    const { json } = await call(`/api/rooms/${id}`, { token });
    if (json.status === 'done' || json.status === 'failed') return json;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('analysis did not finish');
};

test('full flow: upload, invite, paid prompt edit, go, report, deletion', async () => {
  const created = await call('/api/rooms', {
    method: 'POST',
    body: { partyA: { name: 'Acme Corp', email: 'ceo@acme.com' }, partyB: { name: 'Target GmbH', email: 'cto@target.example' } },
  });
  assert.equal(created.status, 201);
  const { roomId: id, token: tokenA, link } = created.json;
  assert.match(link, new RegExp(`#/room/${id}/`));

  // Party A cannot invite before uploading, and unsupported file types are refused.
  assert.equal((await call(`/api/rooms/${id}/submit`, { method: 'POST', token: tokenA })).status, 400);
  assert.equal((await call(`/api/rooms/${id}/files`, { method: 'POST', token: tokenA, form: fileForm('tool.exe', 'x', 'application/octet-stream') })).status, 400);
  assert.equal((await call(`/api/rooms/${id}/files`, { method: 'POST', token: tokenA, form: fileForm('product.md', 'Dashboards and reporting for suppliers') })).status, 201);

  // Uploaded file is stored encrypted, not in plaintext.
  const stored = await fs.readdir(path.join(dataDir, id));
  const blob = await fs.readFile(path.join(dataDir, id, stored[0]));
  assert.ok(!blob.toString('utf8').includes('Dashboards'));

  const invited = await call(`/api/rooms/${id}/submit`, { method: 'POST', token: tokenA });
  assert.equal(invited.json.delivered, false);
  const tokenB = invited.json.inviteLink.split('/').pop();

  // Free plan: prompt is locked. Party B cannot pay or edit.
  assert.equal((await call(`/api/rooms/${id}/prompt`, { method: 'PUT', token: tokenA, body: { prompt: 'x'.repeat(40) } })).status, 402);
  assert.equal((await call(`/api/rooms/${id}/checkout`, { method: 'POST', token: tokenB })).status, 403);

  // Party B uploads docs and a recording; sees only counts of Party A's files.
  assert.equal((await call(`/api/rooms/${id}/files`, { method: 'POST', token: tokenB, form: fileForm('specs.txt', 'Reporting module with dashboards') })).status, 201);
  assert.equal((await call(`/api/rooms/${id}/files`, { method: 'POST', token: tokenB, form: fileForm('demo.mp4', 'fakevideo', 'video/mp4') })).status, 201);
  const viewB = (await call(`/api/rooms/${id}`, { token: tokenB })).json;
  assert.equal(viewB.other.fileCount, 1);
  assert.equal(JSON.stringify(viewB).includes('product.md'), false);
  assert.equal(JSON.stringify(viewB).includes(tokenA), false);

  // Party B presses Go, then Party A pays and edits the prompt, which resets Go.
  assert.equal((await call(`/api/rooms/${id}/go`, { method: 'POST', token: tokenB })).json.me.go, true);
  const paid = await call(`/api/rooms/${id}/checkout`, { method: 'POST', token: tokenA });
  assert.equal(paid.json.plan, 'paid');
  assert.equal(paid.json.payment.amountEur, 50);
  const edited = await call(`/api/rooms/${id}/prompt`, { method: 'PUT', token: tokenA, body: { prompt: 'Compare Product A and Product B for reporting features only.' } });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.other.go, false);

  // A stale prompt hash is rejected.
  assert.equal((await call(`/api/rooms/${id}/go`, { method: 'POST', token: tokenB, body: { promptHash: viewB.promptHash } })).status, 409);

  await call(`/api/rooms/${id}/go`, { method: 'POST', token: tokenA });
  await call(`/api/rooms/${id}/go`, { method: 'POST', token: tokenB });
  const done = await waitDone(id, tokenA);
  assert.equal(done.status, 'done');
  assert.equal(done.report.mode, 'model');

  // Two separate extraction calls, then one comparison with the edited prompt.
  assert.equal(calls.length, 3);
  assert.ok(calls[0].messages[1].content.includes('suppliers'));
  assert.ok(!calls[0].messages[1].content.includes('Reporting module'));
  assert.ok(calls[2].messages[0].content.startsWith('Compare Product A and Product B'));
  assert.ok(!JSON.stringify(calls[2]).includes('suppliers'));

  // Output gate removed names and emails.
  assert.ok(!done.report.markdown.includes('Acme'));
  assert.ok(!done.report.markdown.includes('@'));
  assert.ok(done.report.markdown.includes('recording was uploaded but no transcription model'));

  // Deletion: files gone, receipt present, room locked.
  await new Promise((r) => setTimeout(r, 50));
  const after = (await call(`/api/rooms/${id}`, { token: tokenB })).json;
  assert.equal(after.receipt.ciphertextDeleted, true);
  assert.equal(after.receipt.files.length, 2);
  assert.equal(after.receipt.otherPartyFileCount, 1);
  // Both sides get the same signed session certificate.
  const cert = JSON.parse(Buffer.from(after.certificate.split('.')[1], 'base64url').toString());
  assert.equal(cert.room, id);
  assert.equal(cert.inputs.A.files, 1);
  assert.equal(cert.inputs.B.files, 2);
  assert.equal(cert.deletion.ciphertextDeleted, true);
  assert.equal(cert.cleanRoom.attestationMode, 'none');
  await assert.rejects(fs.access(path.join(dataDir, id)));
  assert.equal((await call(`/api/rooms/${id}/files`, { method: 'POST', token: tokenA, form: fileForm('late.txt', 'x') })).status, 409);
});

test('rejects invalid tokens and unknown rooms', async () => {
  assert.equal((await call('/api/rooms/nope', { token: 'bad' })).status, 404);
  const { json } = await call('/api/rooms', { method: 'POST', body: { partyA: { name: 'A', email: 'a@a.example' }, partyB: { email: 'b@b.example' } } });
  assert.equal((await call(`/api/rooms/${json.roomId}`, { token: 'wrong' })).status, 404);
});
