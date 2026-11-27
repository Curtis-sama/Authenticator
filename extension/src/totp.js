// Génération de codes TOTP (RFC 6238) / HOTP (RFC 4226) avec WebCrypto.
// Fonctionne dans le navigateur (extension) et dans Node >= 20 (tests).

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(input) {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error(`Caractère base32 invalide : "${ch}"`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

const HASHES = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };

export async function hotp(secretBytes, counter, { digits = 6, algorithm = "SHA1" } = {}) {
  const hash = HASHES[algorithm.toUpperCase().replace("-", "")];
  if (!hash) throw new Error(`Algorithme non supporté : ${algorithm}`);
  const key = await crypto.subtle.importKey("raw", secretBytes, { name: "HMAC", hash }, false, ["sign"]);
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export async function totp(secretBase32, { period = 30, digits = 6, algorithm = "SHA1", time = Date.now() } = {}) {
  const counter = Math.floor(time / 1000 / period);
  return hotp(base32Decode(secretBase32), counter, { digits, algorithm });
}

export function secondsRemaining(period = 30, time = Date.now()) {
  return period - (Math.floor(time / 1000) % period);
}
