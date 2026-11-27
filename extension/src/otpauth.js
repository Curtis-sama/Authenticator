// Lecture des liens contenus dans les QR codes :
//  - otpauth://totp/...            (QR affiché par un site quand on active la 2FA)
//  - otpauth-migration://offline?data=...  (QR d'export de Google Authenticator)

import { base32Decode, base32Encode } from "./totp.js";

// Domaines proposés par défaut selon l'émetteur (modifiables ensuite dans le popup).
const KNOWN_DOMAINS = {
  github: ["github.com"],
  google: ["accounts.google.com"],
  microsoft: ["login.live.com", "login.microsoftonline.com", "account.live.com"],
  gitlab: ["gitlab.com"],
  amazon: ["amazon.com", "amazon.fr"],
  "amazon web services": ["signin.aws.amazon.com"],
  aws: ["signin.aws.amazon.com"],
  facebook: ["facebook.com"],
  instagram: ["instagram.com"],
  twitter: ["x.com", "twitter.com"],
  x: ["x.com"],
  discord: ["discord.com"],
  dropbox: ["dropbox.com"],
  slack: ["slack.com"],
  bitbucket: ["bitbucket.org"],
  atlassian: ["id.atlassian.com"],
  npm: ["npmjs.com"],
  cloudflare: ["dash.cloudflare.com"],
  ovh: ["ovh.com", "ovhcloud.com"],
  binance: ["binance.com"],
  coinbase: ["coinbase.com"],
  paypal: ["paypal.com"],
  linkedin: ["linkedin.com"],
  reddit: ["reddit.com"],
  twitch: ["twitch.tv"],
  apple: ["appleid.apple.com"],
  proton: ["account.proton.me"],
  heroku: ["heroku.com"],
  digitalocean: ["cloud.digitalocean.com"],
  stripe: ["dashboard.stripe.com"],
  shopify: ["accounts.shopify.com"],
};

export function guessDomains(issuer = "", label = "") {
  const key = issuer.trim().toLowerCase();
  if (KNOWN_DOMAINS[key]) return [...KNOWN_DOMAINS[key]];
  // L'émetteur ressemble déjà à un domaine (ex : "app.example.com")
  const candidate = (issuer || label).trim().toLowerCase();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(candidate)) return [candidate];
  return [];
}

function makeAccount({ secret, issuer, label, algorithm = "SHA1", digits = 6, period = 30 }) {
  issuer = (issuer || "").trim();
  label = (label || "").trim();
  // Le libellé contient souvent "Émetteur:compte" → on garde seulement le compte.
  if (issuer && label.toLowerCase().startsWith(issuer.toLowerCase() + ":")) {
    label = label.slice(issuer.length + 1).trim();
  } else if (!issuer && label.includes(":")) {
    [issuer, label] = label.split(/:(.*)/s).map((s) => s.trim());
  }
  const normalizedSecret = secret.toUpperCase().replace(/[\s=-]/g, "");
  if (base32Decode(normalizedSecret).length === 0) throw new Error("Clé secrète vide");
  return {
    id: crypto.randomUUID(),
    issuer,
    label,
    secret: normalizedSecret,
    algorithm: algorithm.toUpperCase().replace("-", ""),
    digits: Number(digits),
    period: Number(period),
    domains: guessDomains(issuer, label),
  };
}

export function parseOtpauthUri(uri) {
  const url = new URL(uri.trim());
  if (url.protocol !== "otpauth:") throw new Error("Ce n'est pas un lien otpauth://");
  const type = url.hostname || url.pathname.replace(/^\/\//, "").split("/")[0];
  if (type.toLowerCase() !== "totp") {
    throw new Error("Seuls les codes basés sur le temps (TOTP) sont pris en charge");
  }
  const label = decodeURIComponent(url.pathname.replace(/^\/+/, "").replace(/^totp\//i, ""));
  const p = url.searchParams;
  const secret = p.get("secret");
  if (!secret) throw new Error("Le lien ne contient pas de clé secrète");
  return makeAccount({
    secret,
    issuer: p.get("issuer") || "",
    label,
    algorithm: p.get("algorithm") || "SHA1",
    digits: p.get("digits") || 6,
    period: p.get("period") || 30,
  });
}

// --- Décodage protobuf minimal pour le format d'export Google Authenticator ---

function readVarint(buf, pos) {
  let result = 0;
  let shift = 0;
  while (true) {
    if (pos >= buf.length) throw new Error("Données d'export tronquées");
    const b = buf[pos++];
    result += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return [result, pos];
}

function readMessage(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    let tag;
    [tag, pos] = readVarint(buf, pos);
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (wire === 0) {
      let v;
      [v, pos] = readVarint(buf, pos);
      fields.push({ field, value: v });
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      fields.push({ field, value: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 1) {
      pos += 8;
    } else {
      throw new Error("Format d'export inconnu");
    }
  }
  return fields;
}

const ALGOS = { 0: "SHA1", 1: "SHA1", 2: "SHA256", 3: "SHA512" };
const DIGITS = { 0: 6, 1: 6, 2: 8 };
const utf8 = new TextDecoder();

export function parseMigrationUri(uri) {
  const url = new URL(uri.trim());
  if (url.protocol !== "otpauth-migration:") throw new Error("Ce n'est pas un QR d'export Google Authenticator");
  const data = url.searchParams.get("data");
  if (!data) throw new Error("Le QR d'export ne contient pas de données");
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "+");
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  const accounts = [];
  const skipped = [];
  const payload = readMessage(raw);
  let batch = null;
  for (const { field, value } of payload) {
    if (field === 4) batch = { ...(batch || {}), size: value };
    if (field === 5) batch = { ...(batch || {}), index: value };
    if (field !== 1) continue;
    const otp = { type: 2, algorithm: 1, digits: 1 };
    for (const f of readMessage(value)) {
      if (f.field === 1) otp.secret = f.value;
      if (f.field === 2) otp.name = utf8.decode(f.value);
      if (f.field === 3) otp.issuer = utf8.decode(f.value);
      if (f.field === 4) otp.algorithm = f.value;
      if (f.field === 5) otp.digits = f.value;
      if (f.field === 6) otp.type = f.value;
    }
    if (otp.type === 1) {
      skipped.push(`${otp.issuer || otp.name} (compteur HOTP, non pris en charge)`);
      continue;
    }
    if (otp.algorithm === 4) {
      skipped.push(`${otp.issuer || otp.name} (algorithme MD5, non pris en charge)`);
      continue;
    }
    accounts.push(
      makeAccount({
        secret: base32Encode(otp.secret),
        issuer: otp.issuer,
        label: otp.name,
        algorithm: ALGOS[otp.algorithm] || "SHA1",
        digits: DIGITS[otp.digits] || 6,
        period: 30,
      }),
    );
  }
  return { accounts, skipped, batch };
}

// Point d'entrée unique : accepte n'importe quel texte issu d'un QR code.
export function parseQrText(text) {
  const t = text.trim();
  if (t.startsWith("otpauth-migration://")) return parseMigrationUri(t);
  if (t.startsWith("otpauth://")) return { accounts: [parseOtpauthUri(t)], skipped: [], batch: null };
  throw new Error("Ce QR code n'est pas un code d'authentification (otpauth)");
}

export function hostMatches(host, domain) {
  host = host.toLowerCase().replace(/^www\./, "");
  domain = domain.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  if (!domain) return false;
  return host === domain || host.endsWith("." + domain);
}
