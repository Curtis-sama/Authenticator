// Script injecté dans les pages : repère un champ "code de vérification"
// et le remplit avec le code TOTP fourni par l'extension.
// Il ne fait rien si aucun compte n'est associé au domaine de la page.

(() => {
  const OTP_HINT = /(one[-_ ]?time|otp|totp|2fa|mfa|two[-_ ]?factor|verification[-_ ]?code|verify[-_ ]?code|auth(entication|enticator)?[-_ ]?code|security[-_ ]?code|app[-_ ]?code|otc|token|code de (v[ée]rification|s[ée]curit[ée])|code d.authentification|^code$|pin)/i;
  const NOT_OTP = /(zip|postal|phone|t[ée]l[ée]phone|coupon|promo|captcha|search|recherche|email|user|login|password|passe|card|carte|cvv|cvc)/i;

  const filled = new WeakSet();
  let busy = false;
  let pendingTimer = null;
  // "idle" = on cherche un champ ; "waiting" = on attend une action (déverrouillage, choix) ;
  // "off" = aucun compte pour ce site, on arrête de chercher.
  let state = "idle";

  function isVisible(el) {
    if (el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  }

  function describe(el) {
    const labels = [...(el.labels || [])].map((l) => l.textContent).join(" ");
    return [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), labels, el.getAttribute("data-testid")]
      .filter(Boolean)
      .join(" ");
  }

  const TEXT_TYPES = new Set(["text", "tel", "number", "password", ""]);

  function candidateInputs() {
    return [...document.querySelectorAll("input")].filter(
      (el) => TEXT_TYPES.has((el.getAttribute("type") || "").toLowerCase()) && isVisible(el) && !filled.has(el),
    );
  }

  // Code découpé en plusieurs cases d'un seul chiffre (ex : 6 cases).
  function findSplitGroup(inputs) {
    const singles = inputs.filter((el) => el.maxLength === 1);
    const byParent = new Map();
    for (const el of singles) {
      const p = el.closest("form, fieldset, [role=group]") || el.parentElement?.parentElement || el.parentElement;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(el);
    }
    for (const group of byParent.values()) {
      if (group.length >= 4 && group.length <= 8 && group.every((el) => !el.value)) return group;
    }
    return null;
  }

  function findSingleField(inputs) {
    const explicit = inputs.find((el) => el.autocomplete === "one-time-code" && !el.value);
    if (explicit) return explicit;
    return inputs.find((el) => {
      if (el.value) return false;
      const d = describe(el);
      if (!OTP_HINT.test(d) || NOT_OTP.test(d)) return false;
      if (el.type === "password" && !/otp|code|2fa|mfa|totp/i.test(d)) return false;
      return el.maxLength === -1 || (el.maxLength >= 6 && el.maxLength <= 10);
    });
  }

  function findTarget() {
    const inputs = candidateInputs();
    const group = findSplitGroup(inputs);
    if (group) return { group };
    const field = findSingleField(inputs);
    return field ? { field } : null;
  }

  // Remplit le champ comme si l'utilisateur tapait (compatible React, Angular, Vue...).
  function setValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
      || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function fill(target, code) {
    if (target.group) {
      target.group.forEach((el, i) => {
        setValue(el, code[i] || "");
        filled.add(el);
      });
      target.group[Math.min(code.length, target.group.length) - 1]?.focus();
    } else {
      setValue(target.field, code);
      filled.add(target.field);
    }
  }

  function toast(text, buttons = [], duration = 3500) {
    document.getElementById("__otp_autofill_toast")?.remove();
    const host = document.createElement("div");
    host.id = "__otp_autofill_toast";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <style>
        .t{position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:320px;
           font:13px/1.4 system-ui,sans-serif;background:#111827;color:#f9fafb;
           padding:10px 12px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.25)}
        button{margin:6px 6px 0 0;font:inherit;border:0;border-radius:6px;padding:4px 8px;
           background:#2563eb;color:#fff;cursor:pointer}
      </style><div class="t"><div class="msg"></div><div class="btns"></div></div>`;
    shadow.querySelector(".msg").textContent = text;
    const btns = shadow.querySelector(".btns");
    for (const b of buttons) {
      const el = document.createElement("button");
      el.textContent = b.label;
      el.onclick = () => {
        host.remove();
        b.onClick();
      };
      btns.appendChild(el);
    }
    document.documentElement.appendChild(host);
    if (!buttons.length) setTimeout(() => host.remove(), duration);
  }

  async function attempt(accountId) {
    if (busy || (state !== "idle" && !accountId)) return;
    const target = findTarget();
    if (!target) return;
    busy = true;
    try {
      const res = await chrome.runtime.sendMessage({ type: "get-code", accountId });
      if (!res) return;
      if (res.status === "none") {
        state = "off";
      } else if (res.status === "locked") {
        state = "waiting";
        toast("🔒 Code 2FA prêt : déverrouille l'extension (icône en haut à droite) pour le remplir.", [], 15000);
      } else if (res.status === "choose") {
        state = "waiting";
        toast(
          "Plusieurs comptes pour ce site, lequel utiliser ?",
          res.accounts.map((a) => ({ label: a.label || a.issuer, onClick: () => attempt(a.id) })),
        );
      } else if (res.status === "ok") {
        state = "idle";
        // Si le code expire dans moins de 2 s, on attend le suivant pour éviter un refus.
        if (res.remaining <= 2) {
          clearTimeout(pendingTimer);
          pendingTimer = setTimeout(() => attempt(accountId), res.remaining * 1000 + 300);
          return;
        }
        fill(target, res.code);
        toast(`✅ Code ${res.account.issuer || ""} rempli automatiquement`);
      }
    } catch {
      // Extension rechargée ou indisponible : on ne fait rien.
    } finally {
      busy = false;
    }
  }

  // Les pages de connexion chargent souvent le champ après coup : on surveille le DOM.
  let debounce = null;
  const schedule = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => attempt(), 250);
  };
  new MutationObserver((records) => {
    if (records.every((r) => r.target.id === "__otp_autofill_toast" || [...r.addedNodes, ...r.removedNodes].every((n) => n.id === "__otp_autofill_toast"))) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
  schedule();

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "vault-unlocked") {
      state = "idle";
      document.getElementById("__otp_autofill_toast")?.remove();
      attempt();
    }
  });
})();
