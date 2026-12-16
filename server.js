import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, company, llmConfigured, smtpConfigured } from './lib/config.js';
import { RoomStore, sha256 } from './lib/store.js';
import { classify } from './lib/extract.js';
import { runAnalysis } from './lib/analysis.js';
import { sendInvite } from './lib/mailer.js';
import { initEnclave, attestationView, unsealUpload, signJws, enclaveIdentity, releaseKeyJwk } from './lib/enclave.js';
import { startTlsCache, MARKER } from './lib/tlscache.js';
import fsp from 'node:fs/promises';
import nodePath from 'node:path';
import { certificatePayload } from './public/shared/certificate.js';
import { enforceEgress } from './lib/egress.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function createApp({ store = new RoomStore({ dataDir: config.dataDir, ttlHours: config.roomTtlHours }) } = {}) {
  await store.init();
  enforceEgress();
  await initEnclave();
  // Restore Caddy's certificate before it starts (it waits for the marker file).
  if (config.tlsCache.dataDir) {
    if (config.attestation.mode === 'skr' && config.tlsCache.dir) {
      startTlsCache({ cacheDir: config.tlsCache.dir, dataDir: config.tlsCache.dataDir, releaseKey: () => releaseKeyJwk(config.tlsCache.keyName) }).catch((e) =>
        console.error('[tls-cache] failed:', e.message),
      );
    } else {
      await fsp.writeFile(nodePath.join(config.tlsCache.dataDir, MARKER), new Date().toISOString()).catch(() => {});
    }
  }
  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxFileMb * 1024 * 1024, files: 20 } });

  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }));
  app.use((req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.static(path.join(here, 'public')));

  const baseUrl = (req) => config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
  const roomLink = (req, room, party) => `${baseUrl(req)}/#/room/${room.id}/${room.parties[party].token}`;
  const fail = (res, status, message) => res.status(status).json({ error: message });

  // Resolves the room and the caller's party from the X-Room-Token header.
  const auth = (req, res, next) => {
    const room = store.get(req.params.id);
    const party = store.partyFor(room, req.get('x-room-token'));
    if (!room || !party) return fail(res, 404, 'Room not found or link not valid');
    req.room = room;
    req.party = party;
    next();
  };
  const onlyA = (req, res, next) => (req.party === 'A' ? next() : fail(res, 403, 'Only Party A can do this'));
  const collecting = (req, res, next) =>
    req.room.status === 'collecting' ? next() : fail(res, 409, 'The analysis has already started');

  const smtpReason = (err) =>
    String([err.code, err.responseCode, err.response || err.message].filter(Boolean).join(' '))
      .replace(/\s+/g, ' ')
      .slice(0, 200);

  app.get('/api/config', (req, res) => {
    res.json({ company, githubUrl: config.githubUrl, priceEur: config.priceEur, llmConfigured: llmConfigured(), emailConfigured: smtpConfigured(), maxFileMb: config.maxFileMb });
  });

  // The clean room's public key and the attestation token that binds it to the
  // enclave. Browsers verify it before they seal and upload anything.
  // The attestation service's public signing keys, relayed for browsers in case
  // they cannot fetch them directly (CORS). The browser prefers a direct fetch;
  // keys relayed here are marked as such in the check result.
  let certsCache = null;
  app.get('/api/attestation/certs', async (req, res) => {
    if (config.attestation.mode !== 'skr') return fail(res, 404, 'No attestation in this deployment');
    try {
      if (!certsCache || Date.now() - certsCache.at > 3600 * 1000) {
        const r = await fetch(`https://${config.attestation.maaEndpoint}/certs`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        certsCache = { at: Date.now(), body: await r.json() };
      }
      res.set('Cache-Control', 'public, max-age=3600').json(certsCache.body);
    } catch (e) {
      fail(res, 502, `Could not fetch attestation keys: ${e.message}`);
    }
  });

  app.get('/api/attestation', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(attestationView());
  });

  app.post('/api/rooms', (req, res) => {
    const { partyA = {}, partyB = {} } = req.body || {};
    if (!partyA.name || !EMAIL.test(partyA.email || '')) return fail(res, 400, 'Enter your name and a valid email');
    if (!EMAIL.test(partyB.email || '')) return fail(res, 400, 'Enter a valid email for the seller');
    const room = store.create({
      partyA: { name: String(partyA.name).slice(0, 120), email: partyA.email },
      partyB: { name: String(partyB.name || '').slice(0, 120), email: partyB.email },
    });
    res.status(201).json({ roomId: room.id, token: room.parties.A.token, link: roomLink(req, room, 'A') });
  });

  app.get('/api/rooms/:id', auth, (req, res) => res.json(store.view(req.room, req.party)));

  app.post('/api/rooms/:id/files', auth, collecting, upload.array('files'), async (req, res) => {
    const files = req.files || [];
    if (!files.length) return fail(res, 400, 'No files received');
    const sealed = req.get('x-kidlin-sealed') === 'v1';
    if (config.attestation.requireSealed && !sealed) return fail(res, 400, 'Uploads must be sealed to the clean room key');
    const added = [];
    for (const f of files) {
      if (sealed) {
        try {
          const plain = await unsealUpload(f.buffer, req.room.id, req.party, f.originalname);
          f.buffer.fill(0);
          f.buffer = plain;
          f.size = plain.length;
        } catch {
          return fail(res, 400, `Could not open sealed file ${f.originalname}`);
        }
      }
      const kind = classify(f.originalname);
      if (!kind) return fail(res, 400, `File type not supported: ${f.originalname}`);
      added.push(await store.addFile(req.room, req.party, f, kind));
      f.buffer.fill(0);
    }
    req.room.parties[req.party].go = false;
    store.event(req.room, `Party ${req.party} uploaded ${added.length} file(s)`);
    res.status(201).json({ files: added });
  });

  // Party A finishes uploading and invites Party B by email.
  app.post('/api/rooms/:id/submit', auth, onlyA, collecting, async (req, res) => {
    const room = req.room;
    if (!room.parties.A.files.length) return fail(res, 400, 'Upload at least one document first');
    const link = roomLink(req, room, 'B');
    let delivered = false;
    let mailError = null;
    try {
      ({ delivered } = await sendInvite({ to: room.parties.B.email, toName: room.parties.B.name, fromName: room.parties.A.name, link }));
    } catch (err) {
      // The clean room has no log output, so the reason goes into the room's event log.
      // It holds only the mail server's status line, never uploaded content.
      mailError = smtpReason(err);
      console.error('[mail] sending failed:', mailError);
    }
    room.parties.A.submitted = true;
    store.event(room, delivered ? 'Invitation emailed to Party B' : mailError ? `Invitation email failed (${mailError}); share the link instead` : 'Invitation prepared for Party B (email not configured)');
    res.json({ delivered, inviteLink: delivered ? null : link, ...(mailError ? { mailError } : {}) });
  });

  // Price test: the button shows a price, but prompt editing is free. Nothing is charged.
  app.post('/api/rooms/:id/checkout', auth, onlyA, collecting, (req, res) => {
    const room = req.room;
    if (room.plan !== 'paid') {
      room.plan = 'paid';
      room.payment = { provider: 'none', amountEur: 0, note: 'price test, prompt editing is free', unlockedAt: new Date().toISOString() };
      store.event(room, 'Prompt editing unlocked (free)');
    }
    res.json(store.view(room, 'A'));
  });

  app.put('/api/rooms/:id/prompt', auth, onlyA, collecting, (req, res) => {
    const room = req.room;
    if (room.plan !== 'paid') return fail(res, 402, 'Editing the prompt needs the Pro plan');
    const prompt = String(req.body?.prompt || '').trim();
    if (prompt.length < 20 || prompt.length > 8000) return fail(res, 400, 'The prompt must be between 20 and 8,000 characters');
    room.prompt = prompt;
    room.promptHash = sha256(prompt);
    // A changed prompt needs fresh agreement from both sides.
    room.parties.A.go = false;
    room.parties.B.go = false;
    store.event(room, `Prompt changed by Party A (hash ${room.promptHash.slice(0, 12)}); both sides must press Go again`);
    res.json(store.view(room, 'A'));
  });

  app.post('/api/rooms/:id/go', auth, collecting, (req, res) => {
    const room = req.room;
    const me = room.parties[req.party];
    if (!me.files.length) return fail(res, 400, 'Upload your material first');
    if (req.party === 'A' && !me.submitted) return fail(res, 400, 'Invite the seller first');
    if (req.body?.promptHash && req.body.promptHash !== room.promptHash) return fail(res, 409, 'The prompt changed; review it and press Go again');
    me.go = true;
    store.event(room, `Party ${req.party} pressed Go`);
    if (room.parties.A.go && room.parties.B.go) {
      room.status = 'running';
      store.event(room, 'Both sides pressed Go; analysis started');
      runAnalysis(store, room)
        .then((report) => {
          room.report = report;
          room.status = 'done';
          store.event(room, 'Report ready');
        })
        .catch((err) => {
          room.status = 'failed';
          room.error = 'The analysis failed. Your files have been deleted; please open a new room.';
          console.error('[analysis] failed:', err.message);
        })
        .finally(async () => {
          await store.shred(room, room.status === 'done' ? 'analysis complete' : 'analysis failed');
          try {
            room.certificate = signJws(await certificatePayload(room, enclaveIdentity()));
            store.event(room, 'Session certificate signed');
          } catch (err) {
            console.error('[certificate] signing failed:', err.message);
          }
        });
    }
    res.json(store.view(room, req.party));
  });

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? `Files can be at most ${config.maxFileMb} MB` : err.message);
    console.error(err);
    fail(res, 500, 'Something went wrong');
  });

  const timer = setInterval(() => store.purgeExpired().catch(console.error), 10 * 60 * 1000);
  timer.unref();
  return { app, store };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { app } = await createApp();
  app.listen(config.port, () => {
    console.log(`Kidlin ProductGap on http://localhost:${config.port}`);
    console.log(`Model: ${llmConfigured() ? config.llm.model : 'not configured (demo mode)'}; email: ${smtpConfigured() ? 'SMTP' : 'log only'}`);
  });
}
