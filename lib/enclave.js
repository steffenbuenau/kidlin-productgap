// The clean room's identity. At start the process makes an X25519 key pair that
// never leaves memory, and asks the attestation sidecar for a Microsoft Azure
// Attestation token that binds the public key to this AMD SEV-SNP enclave and to
// the hash of the container policy. Browsers check that token (public/shared/verify.js)
// and then seal every upload to the public key.
//
// ATTESTATION_MODE=none (default, local and CI): same key handling, no token.
// ATTESTATION_MODE=skr (Azure): token from Microsoft's SKR sidecar on SKR_PORT.

import { generateKeyPair, unseal } from '../public/shared/sealed.js';
import { runtimeData } from '../public/shared/verify.js';
import { config } from './config.js';

let state = null;
let refreshTimer = null;

async function fetchToken(publicKey) {
  const res = await fetch(`http://127.0.0.1:${config.attestation.skrPort}/attest/maa`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      maa_endpoint: config.attestation.maaEndpoint,
      runtime_data: Buffer.from(JSON.stringify(runtimeData(publicKey))).toString('base64'),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Attestation sidecar answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).token;
}

export async function initEnclave() {
  const { privateKey, publicKey } = await generateKeyPair();
  state = { privateKey, publicKey, token: null, tokenAt: null, mode: config.attestation.mode };
  if (state.mode === 'skr') {
    state.token = await fetchToken(publicKey);
    state.tokenAt = new Date().toISOString();
    // MAA tokens are short-lived; refresh well before they expire.
    refreshTimer = setInterval(async () => {
      try {
        state.token = await fetchToken(publicKey);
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
  };
}

export const sealedAad = (roomId, party, name) => `${roomId}:${party}:${name}`;

export async function unsealUpload(buffer, roomId, party, name) {
  return Buffer.from(await unseal(buffer, state.privateKey, state.publicKey, sealedAad(roomId, party, name)));
}
