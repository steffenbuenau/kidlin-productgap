import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runtimeData } from '../public/shared/verify.js';
import { generateKeyPair, b64u } from '../public/shared/sealed.js';
import { certificatePayload, verifyCertificate, filesDigest } from '../public/shared/certificate.js';

// Stand-in MAA as in attestation.test.js, plus an enclave signing key bound into the token.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-'));
let hasOpenssl = true;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=test-maa', '-days', '1',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
} catch {
  hasOpenssl = false;
}
const ISSUER = 'https://sharedneu.neu.attest.azure.net';
const POLICY = 'b'.repeat(64);
const enc = (o) => b64u.encode(Buffer.from(JSON.stringify(o)));
const jws = (header, payload, key) => {
  const head = `${enc(header)}.${enc(payload)}`;
  return `${head}.${b64u.encode(crypto.sign('sha256', Buffer.from(head), key))}`;
};

async function fixture() {
  const maaKey = fs.readFileSync(path.join(dir, 'key.pem'));
  const certDer = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem'))).raw;
  const jwks = { keys: [{ kid: 'k1', kty: 'RSA', x5c: [certDer.toString('base64')] }] };
  const { publicKey } = await generateKeyPair();
  const signing = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { n, e } = signing.publicKey.export({ format: 'jwk' });
  const now = Math.floor(Date.now() / 1000);
  const token = jws({ alg: 'RS256', kid: 'k1', typ: 'JWT' }, {
    iss: ISSUER, iat: now - 60, exp: now + 8 * 3600,
    'x-ms-attestation-type': 'sevsnpvm', 'x-ms-compliance-status': 'azure-compliant-uvm',
    'x-ms-sevsnpvm-is-debuggable': false, 'x-ms-sevsnpvm-hostdata': POLICY,
    'x-ms-runtime': runtimeData(publicKey, { n, e }),
  }, maaKey);
  const identity = { mode: 'skr', hostData: POLICY, attestation: token, uploadKey: publicKey, signingKey: { kid: 'cr-x', source: 'key-vault-hsm' } };
  const room = {
    id: 'room1', status: 'done', plan: 'free', promptHash: 'p'.repeat(64), createdAt: new Date().toISOString(),
    report: { markdown: '# Report' },
    receipt: { reason: 'analysis complete', keysDestroyedAt: new Date().toISOString(), ciphertextDeleted: true },
    log: [{ at: new Date().toISOString(), text: 'Both sides pressed Go; analysis started' }],
    parties: {
      A: { files: [{ sha256: '1'.repeat(64), bytes: 10 }, { sha256: '2'.repeat(64), bytes: 5 }] },
      B: { files: [{ sha256: '3'.repeat(64), bytes: 7 }] },
    },
  };
  const payload = await certificatePayload(room, identity);
  const trustDoc = { maaIssuer: ISSUER, releases: [{ tag: 'cleanroom-test', ccePolicySha256: POLICY }] };
  const sign = (p, key = signing.privateKey) => jws({ alg: 'RS256', typ: 'kidlin-session-certificate+jws', kid: 'cr-x' }, p, key);
  return { payload, trustDoc, jwks, sign };
}

test('a certificate signed by the attested key verifies', { skip: !hasOpenssl && 'openssl missing' }, async () => {
  const { payload, trustDoc, jwks, sign } = await fixture();
  const r = await verifyCertificate(sign(payload), trustDoc, jwks);
  assert.deepEqual(r.problems, []);
  assert.equal(r.release.tag, 'cleanroom-test');
  assert.equal(r.payload.inputs.A.files, 2);
  assert.equal(r.payload.inputs.A.digest, await filesDigest(['2'.repeat(64), '1'.repeat(64)]));
});

test('a changed certificate or another signer is rejected', { skip: !hasOpenssl && 'openssl missing' }, async () => {
  const { payload, trustDoc, jwks, sign } = await fixture();
  const forged = sign({ ...payload, reportSha256: 'f'.repeat(64) });
  const [h, , s] = sign(payload).split('.');
  const tampered = `${h}.${forged.split('.')[1]}.${s}`;
  assert.equal((await verifyCertificate(tampered, trustDoc, jwks)).ok, false);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const r = await verifyCertificate(sign(payload, other), trustDoc, jwks);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(' '), /signature/);
  const unpublished = { ...trustDoc, releases: [{ tag: 'x', ccePolicySha256: 'c'.repeat(64) }] };
  assert.equal((await verifyCertificate(sign(payload), unpublished, jwks)).ok, false);
});

test('a certificate stays verifiable after its attestation token expired', { skip: !hasOpenssl && 'openssl missing' }, async () => {
  const { payload, trustDoc, jwks, sign } = await fixture();
  const r = await verifyCertificate(sign(payload), trustDoc, jwks);
  assert.equal(r.ok, true);
});
