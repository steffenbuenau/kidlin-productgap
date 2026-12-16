// The clean room's identity.
//
// Upload key: at start the process makes an X25519 key pair that never leaves memory.
// Browsers seal every upload to its public key.
//
// Signing key: signs the session certificate of every room. In Azure it is an RSA key
// held in the Key Vault HSM (Premium) whose release policy is bound to this release's
// container policy hash. Key Vault releases it only to an enclave whose Microsoft
// Azure Attestation token shows that exact hash, so no one outside an attested clean
// room, Kidlin included, can sign a certificate. The key's name is derived from the
// policy hash, and the deploy workflow creates it with an immutable release policy.
// If the release fails, the enclave makes its own signing key in memory and says so.
//
// Both public keys go into the attestation token (x-ms-runtime), which browsers and
// the certificate check verify against the published releases.
//
// ATTESTATION_MODE=none (default, local and CI): same handling, in-memory keys, no token.
// ATTESTATION_MODE=skr (Azure): token and key release from Microsoft's SKR sidecar.

import crypto from 'node:crypto';
import { generateKeyPair, unseal, b64u } from '../public/shared/sealed.js';
import { runtimeData, decodeJwt } from '../public/shared/verify.js';
import { config } from './config.js';

let state = null;
let refreshTimer = null;

const sidecar = async (path, body) => {
  const res = await fetch(`http://127.0.0.1:${config.attestation.skrPort}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Attestation sidecar ${path} answered HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
};

async function fetchToken(publicKey, signingJwk) {
  const data = await sidecar('/attest/maa', {
    maa_endpoint: config.attestation.maaEndpoint,
    runtime_data: Buffer.from(JSON.stringify(runtimeData(publicKey, signingJwk))).toString('base64'),
  });
  return data.token;
}

// Key Vault key name for a policy hash: the deploy workflow uses the same rule.
export const signingKeyName = (hostData) => `cr-${String(hostData).slice(0, 24)}`;

// Asks Key Vault (through the SKR sidecar) for an exportable key; returns its JWK.
export async function releaseKeyJwk(kid) {
  const data = await sidecar('/key/release', {
    maa_endpoint: config.attestation.maaEndpoint,
    akv_endpoint: config.attestation.akvEndpoint,
    kid,
  });
  return typeof data.key === 'string' ? JSON.parse(data.key) : data.key;
}

async function releaseSigningKey(hostData) {
  const kid = signingKeyName(hostData);
  const jwk = await releaseKeyJwk(kid);
  if (jwk?.kty !== 'RSA' && jwk?.kty !== 'RSA-HSM') throw new Error(`Released key has type ${jwk?.kty}`);
  const privateKey = crypto.createPrivateKey({ key: { ...jwk, kty: 'RSA', key_ops: undefined }, format: 'jwk' });
  return { privateKey, kid, source: 'key-vault-hsm' };
}

function ephemeralSigningKey() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  return { privateKey, kid: `enclave-${crypto.randomBytes(6).toString('hex')}`, source: 'enclave-memory' };
}

const publicJwk = (privateKey) => {
  const { n, e } = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  return { n, e };
};

export async function initEnclave() {
  const { privateKey, publicKey } = await generateKeyPair();
  state = { privateKey, publicKey, token: null, tokenAt: null, mode: config.attestation.mode, hostData: null, signing: null };
  if (state.mode === 'skr') {
    // 1. Attest once to learn this enclave's policy hash.
    const first = await fetchToken(publicKey);
    state.hostData = decodeJwt(first).payload['x-ms-sevsnpvm-hostdata'];
    // 2. Ask Key Vault for the signing key bound to that hash.
    try {
      state.signing = await releaseSigningKey(state.hostData);
    } catch (e) {
      console.error('[attestation] signing key release failed, using an in-memory key:', e.message);
      state.signing = ephemeralSigningKey();
      state.signingError = e.message.slice(0, 300);
    }
  } else {
    state.signing = ephemeralSigningKey();
  }
  state.signing.publicJwk = publicJwk(state.signing.privateKey);
  if (state.mode === 'skr') {
    // 3. Attest again with both public keys bound into the token.
    state.token = await fetchToken(publicKey, state.signing.publicJwk);
    state.tokenAt = new Date().toISOString();
    refreshTimer = setInterval(async () => {
      try {
        state.token = await fetchToken(publicKey, state.signing.publicJwk);
        state.tokenAt = new Date().toISOString();
      } catch (e) {
        console.error('[attestation] refresh failed:', e.message);
      }
    }, 4 * 3600 * 1000);
    refreshTimer.unref();
  }
  return attestationView();
}

export function attestationView() {
  if (!state) throw new Error('Enclave not initialised');
  return {
    mode: state.mode,
    publicKey: state.publicKey,
    token: state.token,
    issuedAt: state.tokenAt,
    maaIssuer: `https://${config.attestation.maaEndpoint}`,
    signingKey: { kid: state.signing.kid, source: state.signing.source, ...state.signing.publicJwk },
  };
}

// Compact JWS (RS256) over a JSON payload, signed with the enclave's signing key.
export function signJws(payload) {
  const header = { alg: 'RS256', typ: 'kidlin-session-certificate+jws', kid: state.signing.kid };
  const enc = (o) => b64u.encode(new TextEncoder().encode(JSON.stringify(o)));
  const input = `${enc(header)}.${enc(payload)}`;
  const sig = crypto.sign('sha256', Buffer.from(input), state.signing.privateKey);
  return `${input}.${b64u.encode(sig)}`;
}

export const enclaveIdentity = () => ({
  mode: state.mode,
  hostData: state.hostData,
  attestation: state.token,
  uploadKey: state.publicKey,
  signingKey: { kid: state.signing.kid, source: state.signing.source },
});

export const sealedAad = (roomId, party, name) => `${roomId}:${party}:${name}`;

export async function unsealUpload(buffer, roomId, party, name) {
  return Buffer.from(await unseal(buffer, state.privateKey, state.publicKey, sealedAad(roomId, party, name)));
}
