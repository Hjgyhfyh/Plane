const desktop = window.planeDesktop;
const form = document.getElementById("unlock");
const title = document.getElementById("title");
const password = document.getElementById("password");
const confirm = document.getElementById("confirm");
const submit = document.getElementById("submit");
const recover = document.getElementById("recover");
const error = document.getElementById("error");
let creating;

async function showState() {
  const state = await desktop.vaultState();
  if (!state) return;
  creating = !state.configured;
  title.textContent = creating ? "Защитите хранилище Plane" : "Хранилище заблокировано";
  document.getElementById("setup").hidden = !creating;
  document.getElementById("confirm-label").hidden = !creating;
  document.getElementById("legacy").hidden = !state.legacySettings;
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
    const result = await (event.submitter === recover ? desktop.recover(value) : desktop.unlock(value));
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

document.getElementById("minimize").addEventListener("click", desktop.minimize);
document.getElementById("close").addEventListener("click", desktop.close);
showState().catch(() => { error.textContent = "Служба Plane недоступна."; });
