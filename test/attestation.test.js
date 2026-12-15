import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyAttestation, runtimeData } from '../public/shared/verify.js';
import { generateKeyPair, b64u } from '../public/shared/sealed.js';

// A stand-in for Microsoft Azure Attestation: an RSA key, a self-signed certificate
// in the JWKS (like MAA's /certs), and tokens with SEV-SNP style claims.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-'));
let hasOpenssl = true;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=test-maa', '-days', '1',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
} catch {
  hasOpenssl = false;
}

const ISSUER = 'https://sharedweu.weu.attest.azure.net';
const POLICY = 'a'.repeat(64);

function setup() {
  const keyPem = fs.readFileSync(path.join(dir, 'key.pem'));
  const certDer = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem'))).raw;
  const jwks = { keys: [{ kid: 'k1', kty: 'RSA', x5c: [certDer.toString('base64')] }] };
  const sign = (payload, kid = 'k1') => {
    const enc = (o) => b64u.encode(Buffer.from(JSON.stringify(o)));
    const head = `${enc({ alg: 'RS256', kid, typ: 'JWT' })}.${enc(payload)}`;
    return `${head}.${b64u.encode(crypto.sign('sha256', Buffer.from(head), keyPem))}`;
  };
  return { jwks, sign };
}

const goodClaims = (publicKey, extra = {}) => ({
  iss: ISSUER,
  exp: Math.floor(Date.now() / 1000) + 3600,
  'x-ms-attestation-type': 'sevsnpvm',
  'x-ms-compliance-status': 'azure-compliant-uvm',
  'x-ms-sevsnpvm-is-debuggable': false,
  'x-ms-sevsnpvm-hostdata': POLICY,
  'x-ms-runtime': runtimeData(publicKey),
  ...extra,
});

const trust = { maaIssuer: ISSUER, hostData: [POLICY] };

test('a genuine token for the upload key passes', { skip: !hasOpenssl && 'openssl missing' }, async () => {
  const { jwks, sign } = setup();
  const { publicKey } = await generateKeyPair();
  const r = await verifyAttestation({ token: sign(goodClaims(publicKey)), publicKey }, trust, jwks);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test('tampering is caught', { skip: !hasOpenssl && 'openssl missing' }, async () => {
  const { jwks, sign } = setup();
  const { publicKey } = await generateKeyPair();
  const other = (await generateKeyPair()).publicKey;
  const cases = {
    'swapped upload key': [{ token: sign(goodClaims(publicKey)), publicKey: other }, /not the one bound/],
    'unpublished policy': [{ token: sign(goodClaims(publicKey, { 'x-ms-sevsnpvm-hostdata': 'b'.repeat(64) })), publicKey }, /not a published release/],
    'debuggable enclave': [{ token: sign(goodClaims(publicKey, { 'x-ms-sevsnpvm-is-debuggable': true })), publicKey }, /debuggable/],
    'wrong issuer': [{ token: sign(goodClaims(publicKey, { iss: 'https://evil.example' })), publicKey }, /issuer/],
    expired: [{ token: sign(goodClaims(publicKey, { exp: 1 })), publicKey }, /expired/],
    'unknown signing key': [{ token: sign(goodClaims(publicKey), 'k2'), publicKey }, /known attestation service key/],
  };
  for (const [name, [att, re]] of Object.entries(cases)) {
    const r = await verifyAttestation(att, trust, jwks);
    assert.equal(r.ok, false, name);
    assert.match(r.problems.join(' '), re, name);
  }
  // A forged signature: payload changed after signing.
  const token = sign(goodClaims(publicKey));
  const [h, , s] = token.split('.');
  const forged = `${h}.${b64u.encode(Buffer.from(JSON.stringify(goodClaims(other))))}.${s}`;
  const r = await verifyAttestation({ token: forged, publicKey: other }, trust, jwks);
  assert.match(r.problems.join(' '), /signature is invalid/);
});

test('claims nested under x-ms-isolation-tee are accepted', { skip: !hasOpenssl && 'openssl missing' }, async () => {
  const { jwks, sign } = setup();
  const { publicKey } = await generateKeyPair();
  const { iss, exp, ...tee } = goodClaims(publicKey);
  const r = await verifyAttestation({ token: sign({ iss, exp, 'x-ms-isolation-tee': tee }), publicKey }, trust, jwks);
  assert.equal(r.ok, true, r.problems.join(' '));
});
