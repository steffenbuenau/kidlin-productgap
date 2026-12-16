// Session certificate: a signed record of what happened in one product gap room.
//
// The clean room signs it (RS256, compact JWS) when the room ends, with its signing
// key. The certificate carries the clean room's attestation token, and that token
// binds the signing key to an AMD SEV-SNP enclave running a published release
// (x-ms-runtime, see verify.js). So anyone can check, without trusting Kidlin:
//   - the certificate was signed inside an attested clean room running release X,
//   - which prompt ran (hash), what each side uploaded (a digest of its file hashes),
//     the report that came out (hash), and when the files were destroyed.
// A party can recompute its own digest from its original files; the other side's
// digest reveals nothing about the files.
// Works in browsers and in Node 20+.

import { b64u } from './sealed.js';
import { verifyAttestation, decodeJwt } from './verify.js';

const te = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async (data) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? te.encode(data) : data));

// Digest of one party's uploads: SHA-256 over the sorted list of file SHA-256s.
export const filesDigest = (fileHashes) => sha256Hex([...fileHashes].sort().join('\n'));

export const CERT_TYPE = 'kidlin-productgap/session-certificate';

/**
 * Builds the payload. `room` is the server's room object after shredding.
 * `identity` is lib/enclave.js enclaveIdentity().
 */
export async function certificatePayload(room, identity, { now = new Date() } = {}) {
  const party = async (p) => {
    const files = room.parties[p].files;
    return { files: files.length, bytes: files.reduce((s, f) => s + f.bytes, 0), digest: await filesDigest(files.map((f) => f.sha256)) };
  };
  const at = (text) => room.log.find((e) => e.text.startsWith(text))?.at || null;
  return {
    type: CERT_TYPE,
    version: 1,
    issuedAt: now.toISOString(),
    room: room.id,
    outcome: room.status, // done | failed | expired
    plan: room.plan,
    promptSha256: room.promptHash,
    reportSha256: room.report?.markdown ? await sha256Hex(room.report.markdown) : null,
    inputs: { A: await party('A'), B: await party('B') },
    timeline: {
      roomCreated: room.createdAt,
      analysisStarted: at('Both sides pressed Go'),
      reportReady: at('Report ready'),
      filesDestroyed: room.receipt?.keysDestroyedAt || null,
    },
    deletion: {
      method: 'Uploads were stored only as AES-256-GCM ciphertext under a per-room key held in enclave memory. The ciphertext was deleted and the key zeroised.',
      reason: room.receipt?.reason || null,
      ciphertextDeleted: Boolean(room.receipt?.ciphertextDeleted),
    },
    cleanRoom: {
      attestationMode: identity.mode,
      policySha256: identity.hostData,
      signingKey: identity.signingKey,
      uploadKey: identity.uploadKey,
      attestation: identity.attestation,
    },
  };
}

async function importRsa(jwk) {
  return crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}

/**
 * Checks a certificate (compact JWS).
 * @param trustDoc  docs/trust/releases.json
 * @param jwks      MAA signing keys (from `${trustDoc.maaIssuer}/certs`)
 * @returns {{ ok, problems, payload, release }}
 */
export async function verifyCertificate(jws, trustDoc, jwks) {
  const problems = [];
  let parts;
  try {
    parts = decodeJwt(String(jws).trim());
  } catch {
    return { ok: false, problems: ['This is not a session certificate (not a valid JWS).'], payload: null, release: null };
  }
  const { header, payload } = parts;
  if (payload.type !== CERT_TYPE) problems.push('This is not a Kidlin ProductGap session certificate.');
  if (header.alg !== 'RS256') problems.push(`Unexpected signature algorithm ${header.alg}.`);
  const cr = payload.cleanRoom || {};
  if (cr.attestationMode !== 'skr' || !cr.attestation) {
    problems.push(cr.attestationMode === 'demo'
      ? 'This certificate comes from the browser demo, not from the attested clean room. Its format is real; its signature is not trusted.'
      : 'The certificate comes from a development server without hardware attestation.');
    return { ok: false, problems, payload, release: null };
  }
  // The attestation as it stood when the certificate was issued.
  const trust = { maaIssuer: trustDoc.maaIssuer, hostData: trustDoc.releases.map((r) => r.ccePolicySha256) };
  const issued = Date.parse(payload.issuedAt);
  const att = await verifyAttestation({ token: cr.attestation, publicKey: cr.uploadKey }, trust, jwks, issued);
  problems.push(...att.problems.map((p) => `Attestation: ${p}`));
  const iat = att.claims?.issuedAt;
  if (iat && issued < iat * 1000 - 60_000) problems.push('The certificate claims to be older than its attestation.');
  const signer = att.claims?.signingKey;
  if (!signer) problems.push('The attestation binds no signing key.');
  else {
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await importRsa(signer), parts.signature, parts.signed);
    if (!valid) problems.push('The certificate signature does not match the attested signing key.');
  }
  if (att.claims?.hostData && cr.policySha256 !== att.claims.hostData) problems.push('The policy hash in the certificate differs from the attested one.');
  const release = trustDoc.releases.find((r) => r.ccePolicySha256 === att.claims?.hostData) || null;
  return { ok: problems.length === 0, problems, payload, release, signingKeySource: cr.signingKey?.source || null };
}

export const certificateFileName = (payload) => `kidlin-productgap-certificate-${payload.room}.jws`;
export { b64u };
