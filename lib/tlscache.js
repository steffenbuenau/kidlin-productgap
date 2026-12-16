// Encrypted cache for Caddy's TLS certificate, so a restart does not need a new one.
//
// Caddy keeps its certificate, private key and ACME account in /data, an emptyDir
// that is empty on every start of the container group. Every start therefore asked
// the CA for a new certificate, and Let's Encrypt allows only five identical ones a
// week. This module keeps a copy outside the enclave without exposing it:
//
//   - The copy lives in an Azure Files share, as one AES-256-GCM encrypted file.
//   - The AES key is derived from an RSA key in the Key Vault HSM ("tls-cache"). Key
//     Vault releases that key only to an enclave whose attestation shows the policy
//     hash of a published release (the deploy workflow keeps the list in the key's
//     release policy). Kidlin staff who can read the share see ciphertext only.
//   - At start the app restores the files into Caddy's /data, then writes a marker
//     file. The Caddy container waits for that marker before it starts.
//   - Every two minutes the app saves a new encrypted copy if the files changed.
//
// If anything fails, the marker is written anyway and Caddy simply obtains a fresh
// certificate, as before.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = Buffer.from('KTC1');
const AAD = Buffer.from('kidlin-productgap tls-cache v1');
const CACHE_FILE = 'caddy-data.enc';
export const MARKER = '.kidlin-restored';
const MAX_FILE = 1024 * 1024;

// AES key from the released RSA private key (its private exponent is the secret).
export function deriveKey(jwk) {
  if (!jwk?.d) throw new Error('Released cache key has no private part');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(jwk.d, 'base64url'), Buffer.alloc(0), AAD, 32));
}

export function encrypt(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(AAD);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}

export function decrypt(key, blob) {
  if (!blob.subarray(0, 4).equals(MAGIC)) throw new Error('Not a TLS cache file');
  const d = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16));
  d.setAAD(AAD);
  d.setAuthTag(blob.subarray(16, 32));
  return Buffer.concat([d.update(blob.subarray(32)), d.final()]);
}

// Caddy's own files under <data>/caddy, without lock files.
async function listFiles(root, rel = '') {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'locks') out.push(...(await listFiles(root, r)));
    } else if (e.isFile()) {
      out.push(r);
    }
  }
  return out.sort();
}

export async function snapshot(dataDir) {
  const root = path.join(dataDir, 'caddy');
  const files = [];
  for (const rel of await listFiles(root)) {
    const buf = await fs.readFile(path.join(root, rel));
    if (buf.length <= MAX_FILE) files.push({ p: rel, b: buf.toString('base64') });
  }
  return files;
}

export const pack = (files) => zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, files })));

export async function unpackInto(dataDir, packed) {
  const { files } = JSON.parse(zlib.gunzipSync(packed).toString());
  const root = path.resolve(dataDir, 'caddy');
  for (const f of files) {
    const dest = path.resolve(root, f.p);
    if (!dest.startsWith(root + path.sep)) continue; // never write outside Caddy's folder
    await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await fs.writeFile(dest, Buffer.from(f.b, 'base64'), { mode: 0o600 });
  }
  return files.length;
}

const digest = (files) => crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');

// Starts the cache. releaseKey() returns the released JWK; dirs come from config.
export async function startTlsCache({ cacheDir, dataDir, releaseKey, intervalMs = 120_000, log = console }) {
  const status = { restored: 0, saved: null, error: null };
  let key = null;
  let last = null;
  try {
    key = deriveKey(await releaseKey());
    try {
      const blob = await fs.readFile(path.join(cacheDir, CACHE_FILE));
      status.restored = await unpackInto(dataDir, decrypt(key, blob));
      last = digest(await snapshot(dataDir));
      log.log?.(`[tls-cache] restored ${status.restored} file(s)`);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      log.log?.('[tls-cache] no saved certificate yet');
    }
  } catch (e) {
    status.error = e.message.slice(0, 200);
    log.error?.('[tls-cache] restore failed, Caddy will get a fresh certificate:', status.error);
  } finally {
    await fs.mkdir(dataDir, { recursive: true }).catch(() => {});
    await fs.writeFile(path.join(dataDir, MARKER), new Date().toISOString());
  }
  if (!key) return { status, saveNow: async () => false, stop() {} };

  const saveNow = async () => {
    const files = await snapshot(dataDir);
    if (!files.some((f) => f.p.startsWith('certificates' + path.sep))) return false;
    const d = digest(files);
    if (d === last) return false;
    const tmp = path.join(cacheDir, `${CACHE_FILE}.tmp`);
    await fs.writeFile(tmp, encrypt(key, pack(files)));
    await fs.rename(tmp, path.join(cacheDir, CACHE_FILE));
    last = d;
    status.saved = new Date().toISOString();
    log.log?.(`[tls-cache] saved ${files.length} file(s)`);
    return true;
  };
  const timer = setInterval(() => saveNow().catch((e) => log.error?.('[tls-cache] save failed:', e.message)), intervalMs);
  timer.unref();
  return { status, saveNow, stop: () => clearInterval(timer) };
}
