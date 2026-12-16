import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startTlsCache, MARKER, deriveKey } from '../lib/tlscache.js';

const jwk = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
const quiet = { log() {}, error() {} };

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tlscache-'));
}

test('saves an encrypted copy and restores it into a fresh data folder', async () => {
  const cache = await tmp();
  const data1 = await tmp();
  const certDir = path.join(data1, 'caddy', 'certificates', 'acme', 'productgap.kidlin.com');
  await fs.mkdir(certDir, { recursive: true });
  await fs.writeFile(path.join(certDir, 'productgap.kidlin.com.key'), 'SECRET-TLS-KEY');
  await fs.mkdir(path.join(data1, 'caddy', 'locks'), { recursive: true });
  await fs.writeFile(path.join(data1, 'caddy', 'locks', 'x.lock'), 'lock');

  const first = await startTlsCache({ cacheDir: cache, dataDir: data1, releaseKey: async () => jwk, log: quiet });
  assert.ok(await fs.stat(path.join(data1, MARKER)));
  assert.equal(await first.saveNow(), true);
  assert.equal(await first.saveNow(), false, 'unchanged files are not saved again');
  first.stop();

  const blob = await fs.readFile(path.join(cache, 'caddy-data.enc'));
  assert.ok(!blob.includes(Buffer.from('SECRET-TLS-KEY')), 'the share only holds ciphertext');

  const data2 = await tmp();
  const second = await startTlsCache({ cacheDir: cache, dataDir: data2, releaseKey: async () => jwk, log: quiet });
  second.stop();
  assert.equal(second.status.restored, 1);
  assert.equal(await fs.readFile(path.join(data2, 'caddy', 'certificates', 'acme', 'productgap.kidlin.com', 'productgap.kidlin.com.key'), 'utf8'), 'SECRET-TLS-KEY');
  await assert.rejects(fs.stat(path.join(data2, 'caddy', 'locks', 'x.lock')));
});

test('a different key cannot open the cache, and Caddy still gets its marker', async () => {
  const cache = await tmp();
  const data1 = await tmp();
  await fs.mkdir(path.join(data1, 'caddy', 'certificates'), { recursive: true });
  await fs.writeFile(path.join(data1, 'caddy', 'certificates', 'c.crt'), 'cert');
  const a = await startTlsCache({ cacheDir: cache, dataDir: data1, releaseKey: async () => jwk, log: quiet });
  await a.saveNow();
  a.stop();
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
  assert.notDeepEqual(deriveKey(other), deriveKey(jwk));
  const data2 = await tmp();
  const b = await startTlsCache({ cacheDir: cache, dataDir: data2, releaseKey: async () => other, log: quiet });
  b.stop();
  assert.equal(b.status.restored, 0);
  assert.ok(b.status.error);
  assert.ok(await fs.stat(path.join(data2, MARKER)));
});

test('a refused key release still lets Caddy start', async () => {
  const data = await tmp();
  const c = await startTlsCache({ cacheDir: await tmp(), dataDir: data, releaseKey: async () => { throw new Error('403 policy'); }, log: quiet });
  c.stop();
  assert.match(c.status.error, /403/);
  assert.ok(await fs.stat(path.join(data, MARKER)));
});
