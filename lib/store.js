// Room store. Uploaded files are encrypted at rest with AES-256-GCM under a
// per-room key that lives only in process memory. When the analysis finishes,
// or the room expires, the ciphertext is deleted and the key is zeroised
// (crypto-shredding). In the target architecture this process runs inside an
// attested confidential VM; see docs/ARCHITECTURE.md.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PROMPT } from './prompts.js';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');

export class RoomStore {
  constructor({ dataDir, ttlHours }) {
    this.dataDir = path.resolve(dataDir);
    this.ttlMs = ttlHours * 3600 * 1000;
    this.rooms = new Map();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
  }

  create({ partyA, partyB }) {
    const id = newId();
    const room = {
      id,
      createdAt: new Date().toISOString(),
      plan: 'free',
      payment: null,
      prompt: DEFAULT_PROMPT,
      promptHash: sha256(DEFAULT_PROMPT),
      status: 'collecting', // collecting | running | done | failed
      error: null,
      report: null,
      receipt: null,
      certificate: null,
      key: crypto.randomBytes(32),
      log: [],
      parties: {
        A: { name: partyA.name, email: partyA.email, token: newId(24), files: [], submitted: false, go: false },
        B: { name: partyB.name, email: partyB.email, token: newId(24), files: [], submitted: false, go: false },
      },
    };
    this.rooms.set(id, room);
    this.event(room, 'Room created by Party A');
    return room;
  }

  get(id) {
    return this.rooms.get(id) || null;
  }

  // Returns 'A', 'B' or null, comparing tokens in constant time.
  partyFor(room, token) {
    if (!room || typeof token !== 'string') return null;
    for (const p of ['A', 'B']) {
      const a = Buffer.from(room.parties[p].token);
      const b = Buffer.from(token);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return p;
    }
    return null;
  }

  event(room, text) {
    room.log.push({ at: new Date().toISOString(), text });
  }

  roomDir(room) {
    return path.join(this.dataDir, room.id);
  }

  async addFile(room, party, { originalname, mimetype, buffer }, kind) {
    if (!room.key) throw new Error('Room keys were already destroyed');
    const fileId = newId(6);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', room.key, iv);
    cipher.setAAD(Buffer.from(`${room.id}:${fileId}`));
    const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
    const tag = cipher.getAuthTag();
    await fs.mkdir(this.roomDir(room), { recursive: true });
    await fs.writeFile(path.join(this.roomDir(room), `${fileId}.bin`), Buffer.concat([iv, tag, ciphertext]));
    const file = {
      id: fileId,
      name: originalname,
      mimetype,
      kind, // document | media
      bytes: buffer.length,
      sha256: sha256(buffer),
      uploadedAt: new Date().toISOString(),
    };
    room.parties[party].files.push(file);
    return file;
  }

  async readFile(room, file) {
    if (!room.key) throw new Error('Room keys were already destroyed');
    const blob = await fs.readFile(path.join(this.roomDir(room), `${file.id}.bin`));
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', room.key, iv);
    decipher.setAAD(Buffer.from(`${room.id}:${file.id}`));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
  }

  // Deletes ciphertext and zeroises the room key. Returns a deletion receipt.
  async shred(room, reason) {
    await fs.rm(this.roomDir(room), { recursive: true, force: true });
    if (room.key) {
      room.key.fill(0);
      room.key = null;
    }
    const receipt = {
      reason,
      keysDestroyedAt: new Date().toISOString(),
      ciphertextDeleted: true,
      files: ['A', 'B'].flatMap((p) => room.parties[p].files.map((f) => ({ party: p, sha256: f.sha256, bytes: f.bytes }))),
      promptSha256: room.promptHash,
      reportSha256: room.report ? sha256(room.report.markdown) : null,
    };
    receipt.receiptSha256 = sha256(JSON.stringify(receipt));
    room.receipt = receipt;
    this.event(room, 'Keys destroyed and uploaded files deleted');
    return receipt;
  }

  async purgeExpired(now = Date.now()) {
    for (const room of this.rooms.values()) {
      if (now - Date.parse(room.createdAt) > this.ttlMs) {
        await this.shred(room, 'expired');
        this.rooms.delete(room.id);
      }
    }
  }

  // What a party may see. The other side's file names and contents are never
  // shown: only how many files it uploaded and their total size.
  view(room, party) {
    const other = party === 'A' ? 'B' : 'A';
    const me = room.parties[party];
    const them = room.parties[other];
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
      error: room.error,
      me: { name: me.name, email: me.email, files: me.files, submitted: me.submitted, go: me.go },
      other: {
        name: them.name,
        fileCount: them.files.length,
        totalBytes: them.files.reduce((s, f) => s + f.bytes, 0),
        submitted: them.submitted,
        go: them.go,
      },
      report: room.report,
      receipt: room.receipt && {
        ...room.receipt,
        files: room.receipt.files.filter((f) => f.party === party),
        otherPartyFileCount: room.receipt.files.filter((f) => f.party === other).length,
      },
      certificate: room.certificate,
      log: room.log,
    };
  }
}
