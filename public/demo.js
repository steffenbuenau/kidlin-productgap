// Static demo: the same API as server.js, simulated in the browser. Used when the
// page is served without the Node backend (for example on GitHub Pages). Rooms
// live in this browser's localStorage and nothing is uploaded anywhere.

import { DEFAULT_PROMPT } from './shared/prompts.js';
import { COMPANY } from './shared/company.js';
import { anonymise, demoReport } from './shared/report.js';
import { certificatePayload, b64u } from './shared/certificate.js';

const KEY = 'kidlin.demo.rooms';
const TEXT_EXT = /\.(txt|md|csv|json|html?)$/i;
const DOC_EXT = /\.(pdf|docx|txt|md|csv|json|html?)$/i;
const MEDIA_EXT = /\.(mp4|mov|webm|mkv|m4a|mp3|wav)$/i;

const load = () => JSON.parse(localStorage.getItem(KEY) || '{}');
const save = (rooms) => localStorage.setItem(KEY, JSON.stringify(rooms));
const now = () => new Date().toISOString();
const rid = (n = 9) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = async (data) => {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
};
const fail = (status, error) => Object.assign(new Error(error), { status });
const event = (room, text) => room.log.push({ at: now(), text });
const link = (room, p) => `${location.origin}${location.pathname}#/room/${room.id}/${room.parties[p].token}`;

function view(room, party) {
  const other = party === 'A' ? 'B' : 'A';
  const me = room.parties[party];
  const them = room.parties[other];
  const strip = (f) => ({ id: f.id, name: f.name, kind: f.kind, bytes: f.bytes, sha256: f.sha256, uploadedAt: f.uploadedAt });
  return {
    id: room.id,
    you: party,
    createdAt: room.createdAt,
    plan: room.plan,
    payment: room.payment,
    prompt: room.prompt,
    promptHash: room.promptHash,
    canEditPrompt: party === 'A' && room.plan === 'paid' && room.status === 'collecting',
    status: room.status,
    error: null,
    me: { name: me.name, email: me.email, files: me.files.map(strip), submitted: me.submitted, go: me.go },
    other: { name: them.name, fileCount: them.files.length, totalBytes: them.files.reduce((s, f) => s + f.bytes, 0), submitted: them.submitted, go: them.go },
    report: room.report,
    receipt: room.receipt && { ...room.receipt, files: room.receipt.files.filter((f) => f.party === party), otherPartyFileCount: room.receipt.files.filter((f) => f.party === other).length },
    log: room.log,
    certificate: room.certificate || null,
  };
}

// Demo certificate: same format as the clean room's, signed with a key made in this
// browser. The check page marks it as not attested, which is correct for the demo.
async function demoCertificate(room) {
  const alg = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
  const keys = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const identity = { mode: 'demo', hostData: null, attestation: null, uploadKey: null, signingKey: { kid: 'demo-browser', source: 'browser-demo' } };
  const payload = await certificatePayload(room, identity);
  const enc = (o) => b64u.encode(new TextEncoder().encode(JSON.stringify(o)));
  const input = `${enc({ alg: 'RS256', typ: 'kidlin-session-certificate+jws', kid: 'demo-browser' })}.${enc(payload)}`;
  const sig = new Uint8Array(await crypto.subtle.sign(alg.name, keys.privateKey, new TextEncoder().encode(input)));
  return `${input}.${b64u.encode(sig)}`;
}

async function finish(room) {
  const corpus = (p) => ({ text: room.parties[p].files.map((f) => f.text || '').join('\n\n') });
  const notes = [];
  for (const p of ['A', 'B']) {
    const skipped = room.parties[p].files.filter((f) => !f.text).length;
    if (skipped) notes.push(`Product ${p}: ${skipped} file(s) such as PDF, DOCX or video are read only by the server version, not by this browser demo.`);
  }
  const markdown = anonymise(demoReport(corpus('A'), corpus('B'), notes), room);
  room.report = { markdown, mode: 'demo', model: null, createdAt: now() };
  room.status = 'done';
  event(room, 'Report ready');
  for (const p of ['A', 'B']) for (const f of room.parties[p].files) delete f.text;
  const receipt = {
    reason: 'analysis complete',
    keysDestroyedAt: now(),
    ciphertextDeleted: true,
    files: ['A', 'B'].flatMap((p) => room.parties[p].files.map((f) => ({ party: p, sha256: f.sha256, bytes: f.bytes }))),
    promptSha256: room.promptHash,
    reportSha256: await sha256(markdown),
  };
  receipt.receiptSha256 = await sha256(JSON.stringify(receipt));
  room.receipt = receipt;
  event(room, 'Uploaded file contents discarded');
  room.certificate = await demoCertificate(room);
  event(room, 'Session certificate signed (demo key)');
}

export async function demoApi(path, { method = 'GET', body, token, form } = {}) {
  if (path === '/api/config') return { company: COMPANY, githubUrl: 'https://github.com/steffenbuenau/kidlin-productgap', priceEur: 50, llmConfigured: false, emailConfigured: false, maxFileMb: 10, demo: true };

  const rooms = load();
  if (path === '/api/rooms' && method === 'POST') {
    const { partyA = {}, partyB = {} } = body || {};
    if (!partyA.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partyA.email || '')) throw fail(400, 'Enter your name and a valid email');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partyB.email || '')) throw fail(400, 'Enter a valid email for the seller');
    const room = {
      id: rid(),
      createdAt: now(),
      plan: 'free',
      payment: null,
      prompt: DEFAULT_PROMPT,
      promptHash: await sha256(DEFAULT_PROMPT),
      status: 'collecting',
      report: null,
      receipt: null,
      log: [],
      parties: {
        A: { name: partyA.name, email: partyA.email, token: rid(24), files: [], submitted: false, go: false },
        B: { name: partyB.name || '', email: partyB.email, token: rid(24), files: [], submitted: false, go: false },
      },
    };
    event(room, 'Room created by Party A');
    rooms[room.id] = room;
    save(rooms);
    return { roomId: room.id, token: room.parties.A.token, link: link(room, 'A') };
  }

  const m = path.match(/^\/api\/rooms\/([^/]+)(?:\/(\w+))?$/);
  const room = m && rooms[m[1]];
  const party = room && ['A', 'B'].find((p) => room.parties[p].token === token);
  if (!room || !party) throw fail(404, 'Room not found or link not valid. Demo rooms live only in the browser that created them.');
  const action = m[2];
  const me = room.parties[party];
  const commit = (result) => (save(rooms), result ?? view(room, party));
  if (!action) return view(room, party);
  if (room.status !== 'collecting') throw fail(409, 'The analysis has already started');

  if (action === 'files') {
    const added = [];
    for (const f of form.getAll('files')) {
      const kind = DOC_EXT.test(f.name) ? 'document' : MEDIA_EXT.test(f.name) ? 'media' : null;
      if (!kind) throw fail(400, `File type not supported: ${f.name}`);
      const file = { id: rid(6), name: f.name, kind, bytes: f.size, sha256: await sha256(await f.arrayBuffer()), uploadedAt: now() };
      if (TEXT_EXT.test(f.name)) file.text = (await f.text()).slice(0, 20000);
      me.files.push(file);
      added.push(file);
    }
    me.go = false;
    event(room, `Party ${party} uploaded ${added.length} file(s)`);
    return commit({ files: added });
  }
  if (action === 'submit') {
    if (party !== 'A') throw fail(403, 'Only Party A can do this');
    if (!me.files.length) throw fail(400, 'Upload at least one document first');
    me.submitted = true;
    event(room, 'Invitation prepared for Party B (demo: no email is sent)');
    return commit({ delivered: false, inviteLink: link(room, 'B') });
  }
  if (action === 'checkout') {
    if (party !== 'A') throw fail(403, 'Only Party A can do this');
    room.plan = 'paid';
    room.payment = room.payment || { provider: 'none', amountEur: 0, note: 'price test, prompt editing is free', unlockedAt: now() };
    event(room, 'Prompt editing unlocked (free)');
    return commit();
  }
  if (action === 'prompt') {
    if (party !== 'A') throw fail(403, 'Only Party A can do this');
    if (room.plan !== 'paid') throw fail(402, 'Editing the prompt needs the Pro plan');
    const prompt = String(body?.prompt || '').trim();
    if (prompt.length < 20 || prompt.length > 8000) throw fail(400, 'The prompt must be between 20 and 8,000 characters');
    room.prompt = prompt;
    room.promptHash = await sha256(prompt);
    room.parties.A.go = room.parties.B.go = false;
    event(room, `Prompt changed by Party A (hash ${room.promptHash.slice(0, 12)}); both sides must press Go again`);
    return commit();
  }
  if (action === 'go') {
    if (!me.files.length) throw fail(400, 'Upload your material first');
    if (party === 'A' && !me.submitted) throw fail(400, 'Invite the seller first');
    if (body?.promptHash && body.promptHash !== room.promptHash) throw fail(409, 'The prompt changed; review it and press Go again');
    me.go = true;
    event(room, `Party ${party} pressed Go`);
    if (room.parties.A.go && room.parties.B.go) {
      event(room, 'Both sides pressed Go; analysis started');
      await finish(room);
    }
    return commit();
  }
  throw fail(404, 'Unknown action');
}
