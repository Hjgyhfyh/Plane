const desktop = window.planeDesktop;
const form = /** @type {HTMLFormElement} */ (document.getElementById("unlock"));
const title = /** @type {HTMLElement} */ (document.getElementById("title"));
const password = /** @type {HTMLInputElement} */ (document.getElementById("password"));
const confirm = /** @type {HTMLInputElement} */ (document.getElementById("confirm"));
const submit = /** @type {HTMLButtonElement} */ (document.getElementById("submit"));
const recover = /** @type {HTMLButtonElement} */ (document.getElementById("recover"));
const error = /** @type {HTMLElement} */ (document.getElementById("error"));
let creating;
/** @type {any} */
let bundle;

function applyStrings() {
  const lock = bundle?.lock;
  if (!lock) return;
  document.documentElement.lang = localeOf();
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const element = /** @type {HTMLElement} */ (node);
    const value = lock[element.dataset.i18n];
    if (typeof value === "string") element.textContent = value;
  }
  for (const node of document.querySelectorAll("[data-i18n-aria]")) {
    const element = /** @type {HTMLElement} */ (node);
    const value = lock[element.dataset.i18nAria];
    if (typeof value === "string") element.setAttribute("aria-label", value);
  }
}

function localeOf() {
  return bundle?.locale || "ru";
}

function errorText(code, fallback = "") {
  const errors = bundle?.errors;
  if (code && errors && typeof errors[code] === "string") return errors[code];
  return fallback || "";
}

function showError(code, fallback = "") {
  error.textContent = errorText(code, fallback);
}

async function loadState(attempts = 5) {
  try {
    return await desktop.vaultState();
  } catch (failure) {
    if (attempts <= 0) throw failure;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return loadState(attempts - 1);
  }
}

async function showState() {
  const state = await loadState();
  if (!state) return;
  bundle = { locale: state.locale, ...state.text };
  applyStrings();
  creating = !state.configured;
  const lock = bundle.lock;
  title.textContent = creating ? lock.titleSetup : lock.titleLocked;
  document.getElementById("setup").hidden = !creating;
  document.getElementById("confirm-label").hidden = !creating;
  document.getElementById("legacy").hidden = !state.legacySettings;
  confirm.hidden = !creating;
  confirm.required = creating;
  password.autocomplete = creating ? "new-password" : "current-password";
  submit.textContent = creating ? lock.create : lock.unlock;
  submit.disabled = false;
  recover.hidden = !state.canRecover;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  if (creating && password.value !== confirm.value) {
    showError(null);
    error.textContent = bundle?.lock?.setupMismatch || "";
    confirm.focus();
    return;
  }
  const value = password.value;
  password.value = "";
  confirm.value = "";
  error.textContent = "";
  submit.disabled = true;
  recover.disabled = true;
  form.setAttribute("aria-busy", "true");
  if (bundle?.lock?.opening) submit.textContent = bundle.lock.opening;
  try {
    const result = await (event.submitter === recover ? desktop.recover(value) : desktop.unlock(value));
    if (result?.error) showError(result.error, result.message);
  } catch {
    error.textContent = bundle?.lock?.serviceUnavailable || "";
  } finally {
    form.setAttribute("aria-busy", "false");
    recover.disabled = false;
    await showState();
    password.focus();
  }
});

document.getElementById("minimize").addEventListener("click", desktop.minimize);
document.getElementById("close").addEventListener("click", desktop.close);
showState().catch(() => {
  // The shared bundle is unavailable if IPC itself failed; never show a raw code.
  error.textContent = errorText("VAULT_SERVICE_UNAVAILABLE") || "Plane";
});
