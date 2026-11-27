const { chromium } = require("playwright");
const http = require("http");
const path = require("path");
const fs = require("fs");
const QRCode = require("qrcode");

const EXT = path.join(__dirname, "..", "extension");
const SHOTS = path.join(__dirname, ".shots");
fs.mkdirSync(SHOTS, { recursive: true });
const SECRET = "JBSWY3DPEHPK3PXP";

async function expectedCodes(secret) {
  const { totp } = await import(path.join(EXT, "src/totp.js"));
  const now = Date.now();
  return [await totp(secret, { time: now - 30000 }), await totp(secret, { time: now }), await totp(secret, { time: now + 30000 })];
}

const pages = {
  "/github": `<form><label for="app_totp">Authentication code</label>
    <input id="app_totp" name="app_otp" type="text" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></form>`,
  "/microsoft": `<input name="otc" id="idTxtBx_SAOTCC_OTC" type="tel" maxlength="8" placeholder="Code" aria-label="Code">`,
  "/split": `<div role="group">${'<input maxlength="1" inputmode="numeric">'.repeat(6)}</div>`,
  "/delayed": `<div id="root"></div><script>setTimeout(()=>{document.getElementById('root').innerHTML='<input name="verification_code" placeholder="Code de vérification">'},1500)</script>`,
  "/login": `<input name="username" placeholder="Email"><input type="password" name="password">`,
};

const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html><title>t</title><body style="font:16px sans-serif;padding:40px">${pages[req.url] || "404"}</body>`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
  if (!cond) failures++;
}

(async () => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const ctx = await chromium.launchPersistentContext("", {
    headless: true,
    channel: "chromium",
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  const extId = new URL(sw.url()).host;
  const extUrl = (p) => `chrome-extension://${extId}/${p}`;
  const errors = [];
  ctx.on("weberror", (e) => errors.push(e.error().message));

  // 1. Création du coffre
  const popup = await ctx.newPage();
  popup.on("pageerror", (e) => errors.push("popup: " + e.message));
  await popup.setViewportSize({ width: 380, height: 560 });
  await popup.goto(extUrl("popup.html"));
  await popup.fill("#setupPw", "motdepasse123");
  await popup.fill("#setupPw2", "motdepasse123");
  await popup.click("#setupForm button[type=submit]");
  await popup.waitForSelector("#mainView:not([hidden])");
  check("création du coffre", true);

  // 2. Ajout manuel d'un compte pour localhost
  await popup.click("#manualBtn");
  await popup.fill("#mIssuer", "GitHub");
  await popup.fill("#mLabel", "octocat");
  await popup.fill("#mSecret", "jbsw y3dp ehpk 3pxp");
  await popup.fill("#mDomains", "localhost");
  await popup.click("#manualForm button[type=submit]");
  await popup.waitForSelector(".item");
  const popupCode = (await popup.textContent(".item .code")).replace(/\s/g, "");
  check("code affiché dans le popup", (await expectedCodes(SECRET)).includes(popupCode), popupCode);

  // 3. Remplissage automatique
  const page = await ctx.newPage();
  for (const p of ["/github", "/microsoft", "/delayed"]) {
    await page.goto(`http://localhost:${port}${p}`);
    const sel = "input:not([name=username])";
    try {
      await page.waitForFunction((s) => document.querySelector(s)?.value?.length >= 6, sel, { timeout: 6000 });
    } catch {}
    const v = await page.inputValue(sel);
    check(`remplissage ${p}`, (await expectedCodes(SECRET)).includes(v), v);
  }
  await page.goto(`http://localhost:${port}/split`);
  await sleep(1500);
  const split = (await page.$$eval("input", (els) => els.map((e) => e.value))).join("");
  check("remplissage /split (6 cases)", (await expectedCodes(SECRET)).includes(split), split);
  await page.screenshot({ path: path.join(SHOTS, "split.png") });

  // 4. Pas de remplissage hors des sites configurés
  await page.goto(`http://127.0.0.1:${port}/github`);
  await sleep(1500);
  check("aucun remplissage sur un autre domaine", (await page.inputValue("#app_totp")) === "");
  check("aucune notif sur un autre domaine", (await page.$("#__otp_autofill_toast")) === null);
  await page.goto(`http://localhost:${port}/login`);
  await sleep(1200);
  check("champs identifiant/mot de passe non touchés", (await page.inputValue("[name=username]")) === "" && (await page.inputValue("[name=password]")) === "");

  // 5. Coffre verrouillé → notif, puis déverrouillage → remplissage
  await popup.click("#lockBtn");
  await popup.waitForSelector("#lockedView:not([hidden])");
  await page.goto(`http://localhost:${port}/github`);
  await sleep(1500);
  check("notif « verrouillé » affichée", (await page.$("#__otp_autofill_toast")) !== null);
  check("rien rempli quand verrouillé", (await page.inputValue("#app_totp")) === "");
  await page.screenshot({ path: path.join(SHOTS, "locked-toast.png") });
  await page.goto(`http://127.0.0.1:${port}/github`);
  await sleep(1200);
  check("pas de notif « verrouillé » sur un site non configuré", (await page.$("#__otp_autofill_toast")) === null);
  await page.goto(`http://localhost:${port}/github`);
  await sleep(800);
  await popup.fill("#unlockPw", "mauvais");
  await popup.click("#unlockForm button[type=submit]");
  await popup.waitForFunction(() => document.getElementById("unlockErr").textContent.length > 0);
  check("mauvais mot de passe refusé", (await popup.textContent("#unlockErr")).includes("incorrect"));
  await popup.fill("#unlockPw", "motdepasse123");
  await popup.click("#unlockForm button[type=submit]");
  await popup.waitForSelector("#mainView:not([hidden])");
  try {
    await page.waitForFunction(() => document.querySelector("#app_totp").value.length === 6, null, { timeout: 5000 });
  } catch {}
  check("remplissage juste après déverrouillage", (await expectedCodes(SECRET)).includes(await page.inputValue("#app_totp")));

  // 6. Import Google Authenticator : image de QR d'export + lien texte
  const { base32Decode } = await import(path.join(EXT, "src/totp.js"));
  const varint = (n) => { const o = []; while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
  const f = (n, b) => [...varint((n << 3) | 2), ...varint(b.length), ...b];
  const fi = (n, v) => [...varint(n << 3), ...varint(v)];
  const s = (x) => [...Buffer.from(x)];
  const otp = (sec, name, issuer) => f(1, [...f(1, [...sec]), ...f(2, s(name)), ...f(3, s(issuer)), ...fi(4, 1), ...fi(5, 1), ...fi(6, 2)]);
  const payload = [
    ...otp(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"), "moi@gmail.com", "Google"),
    ...otp(base32Decode("MFRGGZDFMZTWQ2LK"), "Microsoft:moi@outlook.fr", "Microsoft"),
    ...fi(2, 1), ...fi(3, 1), ...fi(4, 0), ...fi(5, 0),
  ];
  const migration = `otpauth-migration://offline?data=${encodeURIComponent(Buffer.from(payload).toString("base64"))}`;
  const qrPath = path.join(SHOTS, "export-qr.png");
  await QRCode.toFile(qrPath, migration, { width: 400 });

  const imp = await ctx.newPage();
  imp.on("pageerror", (e) => errors.push("import: " + e.message));
  await imp.setViewportSize({ width: 900, height: 1000 });
  await imp.goto(extUrl("import.html"));
  await imp.click('[data-tab="file"]');
  await imp.setInputFiles("#file", qrPath);
  await imp.waitForSelector("#preview tr", { timeout: 8000 }).catch(() => {});
  const rows = await imp.$$eval("#preview tr", (trs) => trs.map((t) => t.querySelector(".issuer").textContent + "|" + t.querySelector(".dom input").value));
  check("QR d'export lu depuis une image", rows.length === 2, JSON.stringify(rows));
  await imp.screenshot({ path: path.join(SHOTS, "import.png"), fullPage: true });
  await imp.click("#importBtn");
  await imp.waitForFunction(() => document.getElementById("importStatus").textContent.includes("importé"));
  check("import confirmé", (await imp.textContent("#importStatus")).includes("2 compte(s) importé(s)"));

  // Réimport du même lien en texte → doublons détectés
  await imp.click('[data-tab="text"]');
  await imp.fill("#uri", migration);
  await imp.click("#uriBtn");
  await imp.click("#importBtn");
  await imp.waitForFunction(() => document.getElementById("importStatus").textContent.includes("déjà"));
  check("doublons ignorés", (await imp.textContent("#importStatus")).includes("2 déjà présent(s)"));

  await popup.reload();
  await popup.waitForSelector(".item");
  await sleep(500);
  check("3 comptes dans le popup", (await popup.$$(".item")).length === 3);
  await popup.screenshot({ path: path.join(SHOTS, "popup.png") });

  // 7. Scanner le QR de la page (activation 2FA d'un site)
  const setupQr = await QRCode.toDataURL("otpauth://totp/Acme:moi?secret=KRSXG5CTMVRXEZLU&issuer=Acme", { width: 260 });
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<!doctype html><body style="padding:40px;font:16px sans-serif"><h1>Activer la 2FA</h1><img src="${setupQr}"></body>`);
  });
  await page.goto(`http://localhost:${port}/setup`);
  await page.bringToFront();
  // captureVisibleTab nécessite l'activation de l'action : on l'appelle depuis le service worker via l'API de test.
  const capture = await sw.evaluate(async () => {
    try {
      return await chrome.tabs.captureVisibleTab(undefined, { format: "png" });
    } catch (e) {
      return "ERR:" + e.message;
    }
  });
  if (capture.startsWith("ERR:")) {
    const shot = "data:image/png;base64," + (await page.screenshot()).toString("base64");
    const decoded = await popup.evaluate(async (d) => (await import("./src/qr.js")).decodeQrFromDataUrl(d), shot);
    check("QR lu sur une capture d'écran de page (même code que le bouton Scanner)", decoded?.includes("Acme"), decoded);
  } else {
    const decoded = await popup.evaluate(async (d) => (await import("./src/qr.js")).decodeQrFromDataUrl(d), capture);
    check("QR lu sur une capture de page", decoded?.includes("Acme"), decoded);
  }

  check("aucune erreur JS", errors.length === 0, errors.join(" | "));
  await ctx.close();
  server.close();
  console.log(failures ? `\n${failures} échec(s)` : "\nTout est OK");
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
