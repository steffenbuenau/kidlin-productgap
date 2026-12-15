// Sealed uploads. The browser encrypts each file to the clean room's public key,
// which only exists inside the attested container. Works in browsers and Node 20+
// with WebCrypto (X25519, HKDF-SHA256, AES-256-GCM).
//
// Format v1: [0x01][32-byte ephemeral X25519 public key][12-byte IV][ciphertext + 16-byte tag]
// Key: HKDF-SHA256(X25519(ephemeral, recipient), salt = ephemeral || recipient, info = INFO)

const INFO = new TextEncoder().encode('kidlin-productgap sealed v1');
const subtle = () => globalThis.crypto.subtle;

export const b64u = {
  encode: (bytes) => {
    let s = '';
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode: (str) => {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  },
};

export async function generateKeyPair() {
  const pair = await subtle().generateKey({ name: 'X25519' }, false, ['deriveBits']);
  const raw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: b64u.encode(raw) };
}

async function deriveKey(privateKey, peerPublic, salt) {
  const peer = await subtle().importKey('raw', peerPublic, { name: 'X25519' }, false, []);
  const shared = await subtle().deriveBits({ name: 'X25519', public: peer }, privateKey, 256);
  const hk = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// recipientPublic: base64url raw X25519 key. aad: string bound to the context (room id, party).
export async function seal(data, recipientPublic, aad = '') {
  const recipient = b64u.decode(recipientPublic);
  const eph = await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits']);
  const ephRaw = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const key = await deriveKey(eph.privateKey, recipient, concat(ephRaw, recipient));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, key, data));
  return concat(Uint8Array.of(1), ephRaw, iv, ct);
}

export async function unseal(sealed, privateKey, ownPublic, aad = '') {
  const bytes = new Uint8Array(sealed);
  if (bytes[0] !== 1 || bytes.length < 1 + 32 + 12 + 16) throw new Error('Not a sealed v1 payload');
  const ephRaw = bytes.subarray(1, 33);
  const iv = bytes.subarray(33, 45);
  const key = await deriveKey(privateKey, ephRaw, concat(ephRaw, b64u.decode(ownPublic)));
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, key, bytes.subarray(45)));
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
