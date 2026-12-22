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

async function showState() {
  const state = await desktop.vaultState();
  if (!state) return;
  creating = !state.configured;
  title.textContent = creating ? "Защитите хранилище Plane" : "Хранилище заблокировано";
  setup.hidden = !creating;
  confirmLabel.hidden = !creating;
  legacy.hidden = !state.legacySettings;
  confirm.hidden = !creating;
  confirm.required = creating;
  password.autocomplete = creating ? "new-password" : "current-password";
  submit.textContent = creating ? "Создать хранилище" : "Разблокировать";
  submit.disabled = false;
  recover.hidden = !state.canRecover;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  if (creating && password.value !== confirm.value) {
    error.textContent = "Мастер-пароли не совпадают.";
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
  submit.textContent = "Открываем хранилище…";
  try {
    const result = await (/** @type {SubmitEvent} */ (event).submitter === recover ? desktop.recover(value) : desktop.unlock(value));
    if (result?.error) error.textContent = result.error;
  } catch {
    error.textContent = "Служба Plane недоступна.";
  } finally {
    form.setAttribute("aria-busy", "false");
    recover.disabled = false;
    await showState();
    password.focus();
  }
});

element("minimize").addEventListener("click", desktop.minimize);
element("close").addEventListener("click", desktop.close);
showState().catch(() => { error.textContent = "Служба Plane недоступна."; });
