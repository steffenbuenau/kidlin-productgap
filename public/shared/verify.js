// Verifies the clean room's attestation in the browser before anything is uploaded.
//
// The container asks Microsoft Azure Attestation (MAA) for a token. MAA checks the
// AMD SEV-SNP hardware report and signs a JWT with claims about it:
//   x-ms-sevsnpvm-hostdata   hash of the confidential container policy (which images,
//                            commands and settings may run). We publish the expected
//                            value with every release.
//   x-ms-runtime             data the container put into the hardware report; here
//                            the public key that uploads are sealed to.
// So a valid token proves: this public key belongs to a process inside an AMD SEV-SNP
// enclave that runs exactly the published images. Works in browsers and Node 20+.

import { b64u } from './sealed.js';

const td = new TextDecoder();

// Minimal DER reader: returns the SubjectPublicKeyInfo of an X.509 certificate.
function spkiFromCert(der) {
  const read = (buf, pos) => {
    const tag = buf[pos];
    let len = buf[pos + 1];
    let hdr = 2;
    if (len & 0x80) {
      const n = len & 0x7f;
      len = 0;
      for (let i = 0; i < n; i++) len = len * 256 + buf[pos + 2 + i];
      hdr += n;
    }
    return { tag, start: pos, body: pos + hdr, end: pos + hdr + len };
  };
  const cert = read(der, 0);
  const tbs = read(der, cert.body);
  let p = tbs.body;
  let field = read(der, p);
  if (field.tag === 0xa0) p = field.end; // explicit version
  for (let i = 0; i < 5; i++) p = read(der, p).end; // serial, signature alg, issuer, validity, subject
  const spki = read(der, p);
  return der.slice(spki.start, spki.end);
}

async function importJwk(jwk) {
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  if (jwk.n && jwk.e) return crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, alg, false, ['verify']);
  if (jwk.x5c?.[0]) {
    const der = Uint8Array.from(atob(jwk.x5c[0]), (c) => c.charCodeAt(0));
    return crypto.subtle.importKey('spki', spkiFromCert(der), alg, false, ['verify']);
  }
  throw new Error('Signing key has neither n/e nor x5c');
}

export function decodeJwt(token) {
  const [h, p, s] = token.split('.');
  return {
    header: JSON.parse(td.decode(b64u.decode(h))),
    payload: JSON.parse(td.decode(b64u.decode(p))),
    signed: new TextEncoder().encode(`${h}.${p}`),
    signature: b64u.decode(s),
  };
}

// claim lookup: MAA puts SEV-SNP claims at the top level for containers and under
// x-ms-isolation-tee for confidential VMs.
const claim = (payload, name) => payload[name] ?? payload['x-ms-isolation-tee']?.[name];

/**
 * @param {object} attestation  what GET /api/attestation returns: { token, publicKey }
 * @param {object} trust        what the release pins (public/trust.json):
 *                              { maaIssuer, hostData: [allowed policy hashes] }
 * @param {object} jwks         MAA signing keys, from `${maaIssuer}/certs`
 * @returns {{ ok: boolean, problems: string[], claims: object|null }}
 */
export async function verifyAttestation(attestation, trust, jwks, now = Date.now()) {
  const problems = [];
  if (!attestation?.token) return { ok: false, problems: ['The server sent no attestation token.'], claims: null };
  let jwt;
  try {
    jwt = decodeJwt(attestation.token);
  } catch {
    return { ok: false, problems: ['The attestation token is not a valid JWT.'], claims: null };
  }
  const { header, payload } = jwt;

  if (header.alg !== 'RS256') problems.push(`Unexpected signature algorithm ${header.alg}.`);
  const jwk = (jwks?.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) problems.push('The token was not signed by a known attestation service key.');
  else {
    const key = await importJwk(jwk);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, jwt.signature, jwt.signed);
    if (!valid) problems.push('The attestation token signature is invalid.');
  }

  if (payload.iss !== trust.maaIssuer) problems.push(`Token issuer ${payload.iss} is not the pinned attestation service.`);
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < now) problems.push('The attestation token has expired.');
  if (claim(payload, 'x-ms-attestation-type') !== 'sevsnpvm') problems.push('The hardware is not AMD SEV-SNP.');
  if (claim(payload, 'x-ms-compliance-status') !== 'azure-compliant-uvm') problems.push('The container runtime is not Azure-compliant.');
  if (claim(payload, 'x-ms-sevsnpvm-is-debuggable') !== false) problems.push('The enclave is debuggable.');
  const hostData = claim(payload, 'x-ms-sevsnpvm-hostdata');
  if (!trust.hostData?.includes(hostData)) problems.push(`Container policy ${String(hostData).slice(0, 12)}… is not a published release.`);

  const keys = claim(payload, 'x-ms-runtime')?.keys || [];
  if (!keys.some((k) => k.kty === 'OKP' && k.crv === 'X25519' && k.x === attestation.publicKey)) {
    problems.push('The upload key is not the one bound to the attested enclave.');
  }

  const signingKey = keys.find((k) => k.kty === 'RSA' && k.kid === 'certificate-signing') || null;
  return { ok: problems.length === 0, problems, claims: { hostData, issuer: payload.iss, expires: payload.exp, issuedAt: payload.iat, signingKey } };
}

// The runtime_data the container sends to the attestation sidecar. MAA reports it
// back as the x-ms-runtime claim, and its hash is in the hardware report.
// With a signing key, its public part is bound too: session certificates signed by it
// can then only come from this attested enclave.
export const runtimeData = (publicKey, signingKey) => ({
  keys: [
    { kty: 'OKP', crv: 'X25519', kid: 'upload-sealing', x: publicKey },
    ...(signingKey ? [{ kty: 'RSA', kid: 'certificate-signing', n: signingKey.n, e: signingKey.e }] : []),
  ],
});
