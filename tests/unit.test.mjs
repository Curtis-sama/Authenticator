import { test } from "node:test";
import assert from "node:assert/strict";
import { totp, base32Encode, base32Decode, secondsRemaining } from "../extension/src/totp.js";
import { parseOtpauthUri, parseMigrationUri, parseQrText, hostMatches } from "../extension/src/otpauth.js";
import { createVault, unlockVault, encryptAccounts, fromB64 } from "../extension/src/vault.js";

const ascii = (s) => base32Encode(new TextEncoder().encode(s));

test("TOTP : vecteurs officiels RFC 6238", async () => {
  const seeds = {
    SHA1: ascii("12345678901234567890"),
    SHA256: ascii("12345678901234567890123456789012"),
    SHA512: ascii("1234567890123456789012345678901234567890123456789012345678901234"),
  };
  const vectors = [
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ];
  for (const [t, sha1, sha256, sha512] of vectors) {
    const time = t * 1000;
    assert.equal(await totp(seeds.SHA1, { digits: 8, algorithm: "SHA1", time }), sha1);
    assert.equal(await totp(seeds.SHA256, { digits: 8, algorithm: "SHA256", time }), sha256);
    assert.equal(await totp(seeds.SHA512, { digits: 8, algorithm: "SHA512", time }), sha512);
  }
});

test("base32 : aller-retour et tolérance aux espaces", () => {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
  assert.deepEqual(base32Decode("jbsw y3dp ehpk 3pxp"), base32Decode("JBSWY3DPEHPK3PXP"));
  assert.throws(() => base32Decode("ABC1"));
});

test("secondsRemaining", () => {
  assert.equal(secondsRemaining(30, 0), 30);
  assert.equal(secondsRemaining(30, 29_000), 1);
});

test("lien otpauth:// (QR d'activation GitHub)", () => {
  const a = parseOtpauthUri("otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub");
  assert.equal(a.issuer, "GitHub");
  assert.equal(a.label, "octocat");
  assert.equal(a.secret, "JBSWY3DPEHPK3PXP");
  assert.deepEqual(a.domains, ["github.com"]);
  const b = parseOtpauthUri("otpauth://totp/Example%20Co:moi%40ex.com?secret=jbswy3dpehpk3pxp&digits=8&period=60&algorithm=SHA256");
  assert.equal(b.issuer, "Example Co");
  assert.equal(b.label, "moi@ex.com");
  assert.equal(b.digits, 8);
  assert.equal(b.period, 60);
  assert.equal(b.algorithm, "SHA256");
  assert.throws(() => parseOtpauthUri("otpauth://hotp/X?secret=JBSWY3DPEHPK3PXP&counter=1"), /TOTP/);
});

// Encodeur protobuf minimal pour fabriquer un QR d'export Google Authenticator.
function varint(n) {
  const out = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const field = (num, bytes) => [...varint((num << 3) | 2), ...varint(bytes.length), ...bytes];
const fieldInt = (num, v) => [...varint(num << 3), ...varint(v)];
const str = (s) => [...new TextEncoder().encode(s)];

function migrationUri(entries, batch = { size: 1, index: 0 }) {
  const payload = [];
  for (const e of entries) {
    const otp = [
      ...field(1, [...e.secret]),
      ...field(2, str(e.name)),
      ...field(3, str(e.issuer)),
      ...fieldInt(4, e.algorithm ?? 1),
      ...fieldInt(5, e.digits ?? 1),
      ...fieldInt(6, e.type ?? 2),
    ];
    payload.push(...field(1, otp));
  }
  payload.push(...fieldInt(2, 1), ...fieldInt(3, batch.size), ...fieldInt(4, batch.size), ...fieldInt(5, batch.index));
  const b64 = btoa(String.fromCharCode(...payload));
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

test("QR d'export Google Authenticator (otpauth-migration)", async () => {
  const secret = new TextEncoder().encode("12345678901234567890");
  const uri = migrationUri(
    [
      { secret, name: "GitHub:octocat", issuer: "GitHub" },
      { secret: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), name: "moi@gmail.com", issuer: "Google", digits: 2 },
      { secret, name: "vieux", issuer: "Banque", type: 1 },
    ],
    { size: 2, index: 0 },
  );
  const { accounts, skipped, batch } = parseMigrationUri(uri);
  assert.equal(accounts.length, 2);
  assert.equal(skipped.length, 1);
  assert.deepEqual(batch, { size: 2, index: 0 });
  assert.equal(accounts[0].issuer, "GitHub");
  assert.equal(accounts[0].label, "octocat");
  assert.deepEqual(accounts[0].domains, ["github.com"]);
  assert.equal(await totp(accounts[0].secret, { time: 59_000 }), "287082"); // RFC 6238, 6 chiffres
  assert.equal(accounts[1].digits, 8);
  assert.deepEqual(accounts[1].domains, ["accounts.google.com"]);
  assert.equal(parseQrText(uri).accounts.length, 2);
  assert.throws(() => parseQrText("https://example.com"), /otpauth/);
});

test("correspondance des domaines (anti-hameçonnage)", () => {
  assert.ok(hostMatches("github.com", "github.com"));
  assert.ok(hostMatches("www.github.com", "github.com"));
  assert.ok(hostMatches("login.microsoftonline.com", "microsoftonline.com"));
  assert.ok(!hostMatches("github.com.evil.io", "github.com"));
  assert.ok(!hostMatches("evilgithub.com", "github.com"));
  assert.ok(!hostMatches("github.com", ""));
});

test("coffre chiffré : bon et mauvais mot de passe", async () => {
  const { key, vault } = await createVault("motdepasse-solide");
  const accounts = [{ id: "1", issuer: "GitHub", secret: "JBSWY3DPEHPK3PXP", domains: ["github.com"] }];
  const saved = await encryptAccounts(key, fromB64(vault.salt), accounts, vault.iterations);
  assert.ok(!JSON.stringify(saved).includes("JBSWY3DPEHPK3PXP"), "la clé ne doit pas apparaître en clair");
  const opened = await unlockVault("motdepasse-solide", saved);
  assert.deepEqual(opened.accounts, accounts);
  await assert.rejects(unlockVault("mauvais", saved), /incorrect/);
});
