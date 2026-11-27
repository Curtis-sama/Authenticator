import { parseQrText, parseOtpauthUri } from "./src/otpauth.js";
import { decodeQrFromDataUrl } from "./src/qr.js";

const $ = (id) => document.getElementById(id);
const send = async (msg) => {
  const res = await chrome.runtime.sendMessage(msg);
  if (res?.error) throw new Error(res.error);
  return res;
};
const parseDomains = (s) => s.split(/[,\s]+/).map((d) => d.trim().toLowerCase()).filter(Boolean);

let refreshTimer = null;
let accounts = [];
const rendered = new Map(); // id → élément <li>

async function show() {
  const { status, settings } = await send({ type: "status" });
  $("setupView").hidden = status !== "setup";
  $("lockedView").hidden = status !== "locked";
  $("mainView").hidden = status !== "unlocked";
  $("lockBtn").hidden = status !== "unlocked";
  clearInterval(refreshTimer);
  if (status === "locked") $("unlockPw").focus();
  if (status === "setup") $("setupPw").focus();
  if (status === "unlocked") {
    $("autoLock").value = String(settings.autoLockMinutes);
    await refresh(true);
    refreshTimer = setInterval(() => refresh(false), 1000);
  }
}

// --- Création / déverrouillage ---
$("setupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("setupErr").textContent = "";
  if ($("setupPw").value !== $("setupPw2").value) {
    $("setupErr").textContent = "Les deux mots de passe ne correspondent pas.";
    return;
  }
  try {
    e.submitter.disabled = true;
    await send({ type: "setup", password: $("setupPw").value });
    show();
  } catch (err) {
    $("setupErr").textContent = err.message;
  } finally {
    e.submitter.disabled = false;
  }
});

$("unlockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("unlockErr").textContent = "";
  const btn = e.submitter;
  btn.disabled = true;
  btn.textContent = "Déverrouillage…";
  try {
    await send({ type: "unlock", password: $("unlockPw").value });
    $("unlockPw").value = "";
    show();
  } catch (err) {
    $("unlockErr").textContent = err.message;
    $("unlockPw").select();
  } finally {
    btn.disabled = false;
    btn.textContent = "Déverrouiller";
  }
});

$("resetBtn").addEventListener("click", async () => {
  if (!confirm("Supprimer définitivement le coffre et toutes les clés enregistrées ? Tes comptes restent actifs dans Google Authenticator sur ton téléphone.")) return;
  await send({ type: "reset" });
  show();
});

$("lockBtn").addEventListener("click", async () => {
  await send({ type: "lock" });
  show();
});

$("autoLock").addEventListener("change", (e) => send({ type: "settings", settings: { autoLockMinutes: Number(e.target.value) } }));

// --- Liste des codes ---
async function refresh(full) {
  const res = await send({ type: "list" });
  if (res.status !== "ok") return show();
  const ids = res.accounts.map((a) => a.id).join();
  if (full || ids !== accounts.map((a) => a.id).join()) {
    accounts = res.accounts;
    renderList();
  } else {
    accounts = res.accounts;
  }
  for (const a of accounts) updateCode(rendered.get(a.id), a);
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  rendered.clear();
  $("empty").hidden = accounts.length > 0;
  $("search").hidden = accounts.length < 6;
  for (const a of accounts) {
    const li = $("itemTpl").content.firstElementChild.cloneNode(true);
    li.querySelector(".issuer").textContent = a.issuer || "(sans nom)";
    li.querySelector(".label").textContent = a.label;
    const dom = li.querySelector(".domains");
    dom.textContent = a.domains.length ? `Remplissage auto. sur : ${a.domains.join(", ")}` : "⚠️ Aucun site associé : ajoute-en un pour le remplissage auto.";
    dom.classList.toggle("warn", !a.domains.length);

    const codeBtn = li.querySelector(".code");
    codeBtn.addEventListener("click", async () => {
      const current = accounts.find((x) => x.id === a.id);
      await navigator.clipboard.writeText(current.code);
      codeBtn.classList.add("copied");
      codeBtn.dataset.copied = "1";
      codeBtn.textContent = "Copié ✓";
      setTimeout(() => {
        codeBtn.classList.remove("copied");
        delete codeBtn.dataset.copied;
      }, 1200);
    });

    const form = li.querySelector(".edit-form");
    li.querySelector(".edit").addEventListener("click", () => {
      form.querySelector(".e-issuer").value = a.issuer;
      form.querySelector(".e-label").value = a.label;
      form.querySelector(".e-domains").value = a.domains.join(", ");
      form.hidden = !form.hidden;
    });
    form.querySelector(".e-cancel").addEventListener("click", () => (form.hidden = true));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      await send({
        type: "update",
        id: a.id,
        issuer: form.querySelector(".e-issuer").value.trim(),
        label: form.querySelector(".e-label").value.trim(),
        domains: parseDomains(form.querySelector(".e-domains").value),
      });
      refresh(true);
    });
    form.querySelector(".e-delete").addEventListener("click", async () => {
      if (!confirm(`Supprimer ${a.issuer || "ce compte"} de l'extension ? (Il reste dans Google Authenticator.)`)) return;
      await send({ type: "delete", id: a.id });
      refresh(true);
    });

    rendered.set(a.id, li);
    list.appendChild(li);
  }
  applySearch();
}

function updateCode(li, a) {
  if (!li) return;
  const btn = li.querySelector(".code");
  if (!btn.dataset.copied) btn.textContent = a.code.replace(/^(\d{3})(\d{3})$/, "$1 $2").replace(/^(\d{4})(\d{4})$/, "$1 $2");
  btn.classList.toggle("expiring", a.remaining <= 5);
  li.querySelector(".ring-fg").style.strokeDashoffset = String(50.27 * (1 - a.remaining / a.period));
}

function applySearch() {
  const q = $("search").value.trim().toLowerCase();
  for (const a of accounts) {
    const hay = `${a.issuer} ${a.label} ${a.domains.join(" ")}`.toLowerCase();
    rendered.get(a.id).hidden = q && !hay.includes(q);
  }
}
$("search").addEventListener("input", applySearch);

// --- Ajouts ---
$("importBtn").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("import.html") }));

function scanMessage(html, cls = "muted") {
  const el = $("scanMsg");
  el.hidden = false;
  el.className = `pad ${cls}`;
  el.textContent = html;
}

$("scanTabBtn").addEventListener("click", async () => {
  scanMessage("Lecture de la page…");
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(undefined, { format: "png" });
    const text = await decodeQrFromDataUrl(dataUrl);
    if (!text) {
      scanMessage("Aucun QR code trouvé sur la partie visible de la page. Fais défiler pour qu'il soit entièrement visible, puis réessaie.", "error");
      return;
    }
    const { accounts: found } = parseQrText(text);
    const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    const host = tab?.url ? new URL(tab.url).hostname.replace(/^www\./, "") : "";
    for (const a of found) if (!a.domains.length && host) a.domains = [host];
    const res = await send({ type: "add", accounts: found });
    scanMessage(
      res.added
        ? `✅ ${found.map((a) => a.issuer || a.label).join(", ")} ajouté. Pense à le scanner aussi avec ton téléphone pour garder une copie de secours.`
        : "Ce compte est déjà dans l'extension.",
      res.added ? "success" : "muted",
    );
    refresh(true);
  } catch (err) {
    scanMessage(err.message, "error");
  }
});

$("manualBtn").addEventListener("click", () => {
  $("manualForm").hidden = !$("manualForm").hidden;
  if (!$("manualForm").hidden) $("mIssuer").focus();
});
$("manualCancel").addEventListener("click", () => ($("manualForm").hidden = true));

$("manualForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("manualErr").textContent = "";
  try {
    const issuer = $("mIssuer").value.trim();
    const label = $("mLabel").value.trim();
    const raw = $("mSecret").value.trim();
    const account = raw.startsWith("otpauth://")
      ? parseOtpauthUri(raw)
      : parseOtpauthUri(`otpauth://totp/${encodeURIComponent(label || issuer)}?secret=${encodeURIComponent(raw.replace(/\s/g, ""))}&issuer=${encodeURIComponent(issuer)}`);
    if (issuer) account.issuer = issuer;
    if (label) account.label = label;
    const domains = parseDomains($("mDomains").value);
    if (domains.length) account.domains = domains;
    const res = await send({ type: "add", accounts: [account] });
    if (!res.added) throw new Error("Ce compte est déjà enregistré.");
    $("manualForm").reset();
    $("manualForm").hidden = true;
    refresh(true);
  } catch (err) {
    $("manualErr").textContent = err.message;
  }
});

show();
