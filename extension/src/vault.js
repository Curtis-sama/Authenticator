// Coffre chiffré : les clés secrètes sont chiffrées en AES-256-GCM avec une clé
// dérivée du mot de passe maître (PBKDF2-SHA256, 600 000 itérations).
// Le mot de passe maître n'est jamais enregistré.

const ITERATIONS = 600_000;

export const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function deriveKey(password, salt, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    true, // exportable pour être gardée en mémoire de session pendant le déverrouillage
    ["encrypt", "decrypt"],
  );
}

export async function exportKey(key) {
  return toB64(await crypto.subtle.exportKey("raw", key));
}

export async function importKey(b64) {
  return crypto.subtle.importKey("raw", fromB64(b64), { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
}

export async function encryptAccounts(key, salt, accounts, iterations = ITERATIONS) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(accounts));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return { v: 1, salt: toB64(salt), iterations, iv: toB64(iv), data: toB64(data) };
}

export async function decryptAccounts(key, vault) {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(vault.iv) }, key, fromB64(vault.data));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error("Mot de passe maître incorrect");
  }
}

export async function createVault(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt);
  const vault = await encryptAccounts(key, salt, []);
  return { key, vault };
}

export async function unlockVault(password, vault) {
  const key = await deriveKey(password, fromB64(vault.salt), vault.iterations);
  const accounts = await decryptAccounts(key, vault);
  return { key, accounts };
}
