import { parseQrText } from "./src/otpauth.js";
import { decodeQrFromBlob, decodeQrFromVideo } from "./src/qr.js";

const $ = (id) => document.getElementById(id);
const send = async (msg) => {
  const res = await chrome.runtime.sendMessage(msg);
  if (res?.error) throw new Error(res.error);
  return res;
};

const found = new Map(); // secret → compte (évite les doublons quand on rescanne)
const seenQr = new Set();
let stream = null;
let scanning = false;

function setStatus(text, cls = "muted") {
  $("scanStatus").className = `status ${cls}`;
  $("scanStatus").textContent = text;
}

// --- Onglets ---
for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll(".tab")) {
      t.classList.toggle("active", t === tab);
      t.setAttribute("aria-selected", String(t === tab));
    }
    for (const p of document.querySelectorAll(".tab-panel")) p.hidden = p.dataset.panel !== tab.dataset.tab;
    if (tab.dataset.tab !== "cam") stopCamera();
  });
}

// --- Traitement d'un QR lu ---
function handleQrText(text) {
  if (seenQr.has(text)) return false;
  let result;
  try {
    result = parseQrText(text);
  } catch (err) {
    setStatus(err.message, "error");
    return false;
  }
  seenQr.add(text);
  let added = 0;
  for (const a of result.accounts) {
    if (!found.has(a.secret)) {
      found.set(a.secret, { ...a, selected: true });
      added++;
    }
  }
  let msg = `✅ ${added} compte(s) lu(s).`;
  if (result.batch?.size > 1) {
    msg += ` QR ${result.batch.index + 1} sur ${result.batch.size}`;
    if (result.batch.index + 1 < result.batch.size) msg += " : passe au QR suivant sur ton téléphone.";
  }
  if (result.skipped.length) msg += ` Ignoré(s) : ${result.skipped.join(", ")}.`;
  setStatus(msg, "success");
  renderPreview();
  return true;
}

// --- Webcam ---
async function startCamera(deviceId) {
  stopCamera();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "environment", width: { ideal: 1280 } },
      audio: false,
    });
  } catch (err) {
    setStatus(
      err.name === "NotAllowedError"
        ? "Accès à la webcam refusé. Autorise-le dans la barre d'adresse (icône caméra), ou utilise l'onglet Image."
        : "Aucune webcam disponible. Utilise l'onglet Image ou Lien texte.",
      "error",
    );
    return;
  }
  const video = $("video");
  video.srcObject = stream;
  await video.play();
  $("camPlaceholder").hidden = true;
  $("camStop").hidden = false;
  setStatus("Recherche d'un QR code…");

  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
  const sel = $("camSelect");
  sel.hidden = cams.length < 2;
  sel.replaceChildren(...cams.map((c, i) => new Option(c.label || `Caméra ${i + 1}`, c.deviceId)));
  sel.value = stream.getVideoTracks()[0].getSettings().deviceId || "";

  scanning = true;
  const loop = () => {
    if (!scanning) return;
    const text = decodeQrFromVideo(video);
    if (text) handleQrText(text);
    setTimeout(() => requestAnimationFrame(loop), 150);
  };
  loop();
}

function stopCamera() {
  scanning = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $("camPlaceholder").hidden = false;
  $("camStop").hidden = true;
}

$("camStart").addEventListener("click", () => startCamera());
$("camStop").addEventListener("click", stopCamera);
$("camSelect").addEventListener("change", (e) => startCamera(e.target.value));

// --- Images ---
async function handleImages(files) {
  const images = [...files].filter((f) => f.type.startsWith("image/"));
  if (!images.length) return;
  setStatus("Lecture de l'image…");
  let ok = 0;
  for (const f of images) {
    try {
      const text = await decodeQrFromBlob(f);
      if (text && (handleQrText(text) || seenQr.has(text))) ok++;
    } catch {
      /* image illisible */
    }
  }
  if (!ok) setStatus("Aucun QR code trouvé dans l'image. Essaie une image plus nette, où le QR code est entier et bien éclairé.", "error");
}

$("file").addEventListener("change", (e) => handleImages(e.target.files));
const drop = $("drop");
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  handleImages(e.dataTransfer.files);
});
document.addEventListener("paste", (e) => {
  const files = [...e.clipboardData.items].filter((i) => i.kind === "file").map((i) => i.getAsFile());
  if (files.length) {
    e.preventDefault();
    handleImages(files);
  }
});

// --- Texte ---
$("uriBtn").addEventListener("click", () => {
  const lines = $("uri").value.split(/\s+/).filter((l) => l.startsWith("otpauth"));
  if (!lines.length) return setStatus("Colle un lien qui commence par otpauth-migration:// ou otpauth://", "error");
  lines.forEach(handleQrText);
});

// --- Aperçu et import ---
function renderPreview() {
  $("previewPanel").hidden = found.size === 0;
  const tbody = $("preview");
  tbody.replaceChildren();
  for (const a of found.values()) {
    const tr = document.createElement("tr");
    const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: a.selected });
    cb.setAttribute("aria-label", `Importer ${a.issuer}`);
    cb.addEventListener("change", () => (a.selected = cb.checked));
    const dom = Object.assign(document.createElement("input"), { type: "text", value: a.domains.join(", "), placeholder: "ex : github.com" });
    dom.addEventListener("input", () => (a.domains = dom.value.split(/[,\s]+/).map((d) => d.trim().toLowerCase()).filter(Boolean)));
    const cells = [
      ["", cb],
      ["issuer", a.issuer || "(sans nom)"],
      ["lbl", a.label],
      ["dom", dom],
    ];
    for (const [cls, content] of cells) {
      const td = document.createElement("td");
      if (cls) td.className = cls;
      if (typeof content === "string") {
        td.textContent = content;
        td.title = content;
      } else td.appendChild(content);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

$("importBtn").addEventListener("click", async () => {
  const selected = [...found.values()].filter((a) => a.selected).map(({ selected, ...a }) => a);
  if (!selected.length) return;
  const st = $("importStatus");
  try {
    const res = await send({ type: "add", accounts: selected });
    st.className = "grow success";
    st.textContent = `✅ ${res.added} compte(s) importé(s)${res.duplicates ? `, ${res.duplicates} déjà présent(s)` : ""}. Tu peux fermer cet onglet.`;
    stopCamera();
    found.clear();
    seenQr.clear();
    $("preview").replaceChildren();
  } catch (err) {
    st.className = "grow error";
    st.textContent = err.message;
  }
});

(async () => {
  const { status } = await send({ type: "status" });
  if (status !== "unlocked") {
    $("lockedMsg").hidden = false;
    $("content").hidden = true;
  }
})();
