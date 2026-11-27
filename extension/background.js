// Service worker : seul endroit où le coffre est déchiffré.
// - La clé de déchiffrement est gardée dans chrome.storage.session (mémoire uniquement,
//   effacée à la fermeture du navigateur, inaccessible aux pages web).
// - Un code n'est donné à une page QUE si son domaine correspond à un compte.

import { totp, secondsRemaining } from "./src/totp.js";
import { createVault, unlockVault, decryptAccounts, encryptAccounts, exportKey, importKey, fromB64 } from "./src/vault.js";
import { hostMatches } from "./src/otpauth.js";

chrome.storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });

const DEFAULT_SETTINGS = { autoLockMinutes: 60 };

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function getVault() {
  return (await chrome.storage.local.get("vault")).vault || null;
}

async function getSessionKey() {
  const { sessionKey } = await chrome.storage.session.get("sessionKey");
  return sessionKey ? importKey(sessionKey) : null;
}

async function scheduleAutoLock() {
  const { autoLockMinutes } = await getSettings();
  await chrome.alarms.clear("autolock");
  if (autoLockMinutes > 0) chrome.alarms.create("autolock", { delayInMinutes: autoLockMinutes });
}

async function lock() {
  await chrome.storage.session.remove("sessionKey");
  await chrome.alarms.clear("autolock");
  chrome.action.setBadgeText({ text: "" });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "autolock") lock();
});

async function loadAccounts() {
  const key = await getSessionKey();
  const vault = await getVault();
  if (!key || !vault) return null;
  return decryptAccounts(key, vault);
}

// Empreintes SHA-256 des domaines configurés, stockées en clair : elles permettent de savoir
// si une page est concernée même coffre verrouillé, sans révéler la liste des sites.
async function hashDomain(d) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("otp-autofill:" + d));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function normalizeDomain(d) {
  return d.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

async function hostIsConfigured(host) {
  const { domainHashes = [] } = await chrome.storage.local.get("domainHashes");
  const parts = normalizeDomain(host).split(".");
  for (let i = 0; i < parts.length; i++) {
    if (domainHashes.includes(await hashDomain(parts.slice(i).join(".")))) return true;
  }
  return false;
}

async function saveAccounts(accounts) {
  const key = await getSessionKey();
  const vault = await getVault();
  if (!key || !vault) throw new Error("Coffre verrouillé");
  const updated = await encryptAccounts(key, fromB64(vault.salt), accounts, vault.iterations);
  const domains = [...new Set(accounts.flatMap((a) => a.domains.map(normalizeDomain)).filter(Boolean))];
  const domainHashes = await Promise.all(domains.map(hashDomain));
  await chrome.storage.local.set({ vault: updated, domainHashes });
}

async function status() {
  const vault = await getVault();
  if (!vault) return "setup";
  return (await getSessionKey()) ? "unlocked" : "locked";
}

async function codeFor(account) {
  const time = Date.now();
  return {
    code: await totp(account.secret, { ...account, time }),
    remaining: secondsRemaining(account.period, time),
  };
}

const publicView = (a) => ({
  id: a.id,
  issuer: a.issuer,
  label: a.label,
  domains: a.domains,
  period: a.period,
  digits: a.digits,
});

function notifyTabsUnlocked() {
  chrome.tabs.query({}, (tabs) => {
    for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: "vault-unlocked" }).catch(() => {});
  });
}

// --- Messages venant des pages web (content script) ---
async function handleContent(msg, sender) {
  if (msg.type !== "get-code") return { status: "error" };
  // On se fie à l'URL réelle de l'onglet fournie par le navigateur, jamais à ce que dit la page.
  const host = new URL(sender.url).hostname;
  const vault = await getVault();
  if (!vault) return { status: "none" };
  const accounts = await loadAccounts();
  if (!accounts) {
    if (!(await hostIsConfigured(host))) return { status: "none" };
    // On ne révèle rien sur les comptes tant que c'est verrouillé : juste un badge.
    chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    chrome.action.setBadgeText({ text: "🔒", tabId: sender.tab?.id });
    return { status: "locked" };
  }
  const matches = accounts.filter((a) => a.domains.some((d) => hostMatches(host, d)));
  if (matches.length === 0) return { status: "none" };
  let account = matches[0];
  if (matches.length > 1) {
    if (!msg.accountId) return { status: "choose", accounts: matches.map(publicView) };
    account = matches.find((a) => a.id === msg.accountId);
    if (!account) return { status: "none" };
  }
  await scheduleAutoLock(); // l'utilisation repousse le verrouillage automatique
  return { status: "ok", ...(await codeFor(account)), account: publicView(account) };
}

// --- Messages venant du popup et de la page d'import (pages de l'extension) ---
async function handleExtension(msg) {
  switch (msg.type) {
    case "status":
      return { status: await status(), settings: await getSettings() };

    case "setup": {
      if (await getVault()) throw new Error("Un coffre existe déjà");
      if (!msg.password || msg.password.length < 8) throw new Error("Le mot de passe maître doit faire au moins 8 caractères");
      const { key, vault } = await createVault(msg.password);
      await chrome.storage.local.set({ vault });
      await chrome.storage.session.set({ sessionKey: await exportKey(key) });
      await scheduleAutoLock();
      return { ok: true };
    }

    case "unlock": {
      const vault = await getVault();
      const { key } = await unlockVault(msg.password, vault);
      await chrome.storage.session.set({ sessionKey: await exportKey(key) });
      await scheduleAutoLock();
      chrome.action.setBadgeText({ text: "" });
      notifyTabsUnlocked();
      return { ok: true };
    }

    case "lock":
      await lock();
      return { ok: true };

    case "list": {
      const accounts = await loadAccounts();
      if (!accounts) return { status: "locked" };
      const out = [];
      for (const a of accounts) out.push({ ...publicView(a), ...(await codeFor(a)) });
      return { status: "ok", accounts: out };
    }

    case "add": {
      const accounts = await loadAccounts();
      if (!accounts) throw new Error("Coffre verrouillé");
      let added = 0;
      let duplicates = 0;
      for (const acc of msg.accounts) {
        if (accounts.some((a) => a.secret === acc.secret)) {
          duplicates++;
          continue;
        }
        accounts.push({ ...acc, id: acc.id || crypto.randomUUID() });
        added++;
      }
      await saveAccounts(accounts);
      notifyTabsUnlocked();
      return { ok: true, added, duplicates };
    }

    case "update": {
      const accounts = await loadAccounts();
      if (!accounts) throw new Error("Coffre verrouillé");
      const a = accounts.find((x) => x.id === msg.id);
      if (!a) throw new Error("Compte introuvable");
      if (msg.issuer !== undefined) a.issuer = msg.issuer;
      if (msg.label !== undefined) a.label = msg.label;
      if (msg.domains !== undefined) a.domains = msg.domains;
      await saveAccounts(accounts);
      return { ok: true };
    }

    case "delete": {
      const accounts = await loadAccounts();
      if (!accounts) throw new Error("Coffre verrouillé");
      await saveAccounts(accounts.filter((a) => a.id !== msg.id));
      return { ok: true };
    }

    case "settings": {
      const settings = { ...(await getSettings()), ...msg.settings };
      await chrome.storage.local.set({ settings });
      if ((await status()) === "unlocked") await scheduleAutoLock();
      return { ok: true, settings };
    }

    case "reset": {
      await lock();
      await chrome.storage.local.remove(["vault", "domainHashes"]);
      return { ok: true };
    }

    default:
      throw new Error("Message inconnu");
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromExtensionPage = sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL(""));
  const handler = fromExtensionPage ? handleExtension(msg) : sender.tab ? handleContent(msg, sender) : null;
  if (!handler) return false;
  handler.then(sendResponse, (e) => sendResponse({ error: e.message }));
  return true; // réponse asynchrone
});
