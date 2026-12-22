const desktop = window.planeDesktop;
/** @param {string} id @returns {HTMLElement} */
const element = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const form = /** @type {HTMLFormElement} */ (element("unlock"));
const title = element("title");
const setup = element("setup");
const confirmLabel = element("confirm-label");
const legacy = element("legacy");
const password = /** @type {HTMLInputElement} */ (element("password"));
const confirm = /** @type {HTMLInputElement} */ (element("confirm"));
const submit = /** @type {HTMLButtonElement} */ (element("submit"));
const recover = /** @type {HTMLButtonElement} */ (element("recover"));
const error = element("error");
let creating = false;
/** @type {any} */
let bundle;

function applyStrings() {
  const lock = bundle?.lock;
  if (!lock) return;
  document.documentElement.lang = localeOf();
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const target = /** @type {HTMLElement} */ (node);
    const key = target.dataset.i18n;
    const value = key ? lock[key] : undefined;
    if (typeof value === "string") target.textContent = value;
  }
  for (const node of document.querySelectorAll("[data-i18n-aria]")) {
    const target = /** @type {HTMLElement} */ (node);
    const key = target.dataset.i18nAria;
    const value = key ? lock[key] : undefined;
    if (typeof value === "string") target.setAttribute("aria-label", value);
  }
}

function localeOf() {
  return bundle?.locale || "ru";
}

/**
 * @param {any} code
 * @param {string} [fallback]
 * @returns {string}
 */
function errorText(code, fallback = "") {
  const errors = bundle?.errors;
  if (code && errors && typeof errors[code] === "string") return errors[code];
  return fallback || "";
}

/**
 * @param {any} code
 * @param {string} [fallback]
 */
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
  setup.hidden = !creating;
  confirmLabel.hidden = !creating;
  legacy.hidden = !state.legacySettings;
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
    const result = await (/** @type {SubmitEvent} */ (event).submitter === recover ? desktop.recover(value) : desktop.unlock(value));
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

element("minimize").addEventListener("click", desktop.minimize);
element("close").addEventListener("click", desktop.close);
showState().catch(() => {
  // The shared bundle is unavailable if IPC itself failed; never show a raw code.
  error.textContent = errorText("VAULT_SERVICE_UNAVAILABLE") || "Plane";
});
