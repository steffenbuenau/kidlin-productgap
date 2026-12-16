// Browser check of the clean room before anything is uploaded.
//
// 1. Ask the clean room for its upload key and its attestation token.
// 2. Load the published releases (policy hashes) from GitHub, not from the server.
// 3. Verify the token: signed by Microsoft Azure Attestation, AMD SEV-SNP, not
//    debuggable, running a published policy, and carrying this exact upload key.
// 4. Only then are files sealed to that key in the browser and uploaded.

import { verifyAttestation } from './shared/verify.js';
import { seal } from './shared/sealed.js';

const TRUST_URL = 'https://raw.githubusercontent.com/steffenbuenau/kidlin-productgap/main/docs/trust/releases.json';

let state = null; // { mode, ok, problems, publicKey, claims, release, keysVia }

async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

// The published releases, straight from GitHub (not from the clean room).
let trustCache = null;
export const trustDocument = () => (trustCache ||= getJson(TRUST_URL).catch((e) => ((trustCache = null), Promise.reject(e))));

// Microsoft Azure Attestation's signing keys; relayed by the clean room if the
// browser cannot fetch them directly. Returns the JWKS (and how it was obtained).
export async function maaKeys(issuer, withSource = false) {
  try {
    const jwks = await getJson(`${issuer}/certs`);
    return withSource ? { jwks, via: 'attestation service' } : jwks;
  } catch {
    const jwks = await getJson('/api/attestation/certs');
    return withSource ? { jwks, via: 'relayed by the clean room' } : jwks;
  }
}

export async function checkCleanRoom() {
  let att;
  try {
    att = await getJson('/api/attestation');
  } catch {
    state = { mode: 'unavailable', ok: false, problems: ['The clean room did not answer the attestation request.'] };
    return state;
  }
  if (att.mode !== 'skr') {
    state = { mode: att.mode || 'none', ok: false, problems: ['This server runs without hardware attestation (development mode).'] };
    return state;
  }
  try {
    const trustDoc = await trustDocument();
    const trust = { maaIssuer: trustDoc.maaIssuer, hostData: trustDoc.releases.map((r) => r.ccePolicySha256) };
    const { jwks, via: keysVia } = await maaKeys(trust.maaIssuer, true);
    const result = await verifyAttestation(att, trust, jwks);
    const release = trustDoc.releases.find((r) => r.ccePolicySha256 === result.claims?.hostData) || null;
    state = { mode: 'skr', ok: result.ok, problems: result.problems, publicKey: att.publicKey, claims: result.claims, release, keysVia };
  } catch (e) {
    state = { mode: 'skr', ok: false, problems: [`Could not complete the check: ${e.message}`] };
  }
  return state;
}

export const cleanRoomState = () => state;

// Seals each file to the attested key. The associated data binds a file to this
// room, this party and this file name, so it cannot be replayed elsewhere.
export async function sealFiles(files, roomId, party) {
  const form = new FormData();
  for (const f of files) {
    const sealed = await seal(new Uint8Array(await f.arrayBuffer()), state.publicKey, `${roomId}:${party}:${f.name}`);
    form.append('files', new Blob([sealed], { type: 'application/octet-stream' }), f.name);
  }
  return form;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function attestationHtml(s = state) {
  if (!s || s.mode === 'demo') return '';
  if (s.ok) {
    const rel = s.release;
    const relLink = rel ? `<a href="https://github.com/steffenbuenau/kidlin-productgap/releases/tag/${esc(rel.tag)}">${esc(rel.tag)}</a> (commit <a href="https://github.com/steffenbuenau/kidlin-productgap/commit/${esc(rel.commit)}">${esc(rel.commit.slice(0, 7))}</a>)` : 'a published release';
    return `<div class="attest ok" style="border-left:4px solid #2e7d32;background:#eef7ee;padding:.75rem 1rem;margin:1rem 0"><strong>Verified in your browser:</strong> this clean room runs on AMD SEV-SNP hardware, attested by Microsoft Azure Attestation, debugging off, with the published code ${relLink}. Your files are encrypted in this browser to a key that only this attested clean room holds. <span class="muted">Policy ${esc(s.claims.hostData.slice(0, 16))}…, signing keys ${esc(s.keysVia)}.</span></div>`;
  }
  if (s.mode === 'skr') {
    return `<div class="attest bad" style="border-left:4px solid #c62828;background:#fdecea;padding:.75rem 1rem;margin:1rem 0"><strong>The clean room could not be verified, so uploads are blocked.</strong><ul>${s.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>`;
  }
  return `<div class="attest warn" style="border-left:4px solid #b26a00;background:#fff4e5;padding:.75rem 1rem;margin:1rem 0"><strong>Not attested:</strong> ${esc(s.problems[0] || 'this server runs without hardware attestation.')} Use demo data only.</div>`;
}
