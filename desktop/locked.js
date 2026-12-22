const desktop = window.planeDesktop;
const form = document.getElementById("unlock");
const title = document.getElementById("title");
const password = document.getElementById("password");
const passwordLabel = document.getElementById("password-label");
const confirm = document.getElementById("confirm");
const confirmLabel = document.getElementById("confirm-label");
const submit = document.getElementById("submit");
const recover = document.getElementById("recover");
const error = document.getElementById("error");
const setup = document.getElementById("setup");
const legacy = document.getElementById("legacy");
const hello = document.getElementById("hello");
const helloTitle = document.getElementById("hello-title");
const helloText = document.getElementById("hello-text");
const helloSubmit = document.getElementById("hello-submit");
const helloNote = document.getElementById("hello-note");
const helloReasons = {
  NOT_CONFIGURED: "Windows Hello не настроен в этом профиле Windows.",
  NOT_SUPPORTED: "Windows Hello не поддерживается на этом компьютере.",
  DISABLED_BY_POLICY: "Windows Hello отключён политикой Windows.",
  DEVICE_BUSY: "Устройство Windows Hello сейчас занято.",
  UNSUPPORTED_PLATFORM: "Windows Hello доступен только в Windows.",
};
const creatingHelloText = "Windows Hello запросит PIN, отпечаток или лицо при каждом открытии. Ключ привязан к профилю Windows. При потере профиля, сбросе Windows Hello или восстановлении войти без пароля нельзя — резервной копии пароля нет.";
const lockedHelloText = "Подтвердите вход через Windows Hello (PIN, отпечаток или лицо). Без подтверждения ключ не расшифровывается. Мастер-пароль не создавался, восстановление без ключа Windows Hello невозможно.";

let state;
let helloRequest = 0;
let busy = false;

function focusPrimary() {
  if (state && state.mode === "windows-hello") helloSubmit.focus();
  else password.focus();
}

function renderFreshHello(availability) {
  hello.hidden = false;
  if (availability?.available === true) {
    helloTitle.hidden = false;
    helloTitle.textContent = "Пропустить создание пароля";
    helloText.hidden = false;
    helloText.textContent = creatingHelloText;
    helloSubmit.hidden = false;
    helloSubmit.disabled = busy;
    helloNote.hidden = true;
    return;
  }
  helloTitle.hidden = true;
  helloText.hidden = true;
  helloSubmit.hidden = true;
  helloNote.hidden = false;
  const reason = helloReasons[availability?.code] || "Windows Hello сейчас недоступен.";
  helloNote.textContent = "Windows Hello недоступен. " + reason + " Создайте мастер-пароль.";
}

async function showState() {
  const next = await desktop.vaultState();
  if (!next) return;
  state = next;
  const existingHello = state.configured && state.mode === "windows-hello";
  const creating = !state.configured && !existingHello;
  const fresh = creating && Boolean(state.fresh);
  const request = ++helloRequest;
  title.textContent = creating ? "Защитите хранилище Plane" : "Хранилище заблокировано";
  setup.hidden = !creating;
  passwordLabel.hidden = existingHello;
  password.hidden = existingHello;
  password.required = !existingHello;
  confirmLabel.hidden = !creating;
  confirm.hidden = !creating;
  confirm.required = creating;
  password.autocomplete = creating ? "new-password" : "current-password";
  legacy.hidden = !state.legacySettings || existingHello;
  submit.hidden = existingHello;
  recover.hidden = !state.canRecover || existingHello;
  submit.textContent = creating ? "Создать хранилище" : "Разблокировать";
  submit.disabled = busy;
  recover.disabled = busy;
  hello.hidden = true;
  helloTitle.hidden = true;
  helloText.hidden = true;
  helloSubmit.hidden = true;
  helloNote.hidden = true;
  helloSubmit.disabled = busy;
  helloSubmit.textContent = existingHello ? "Разблокировать с Windows Hello" : "Пропустить и использовать Windows Hello";
  if (existingHello) {
    hello.hidden = false;
    helloTitle.hidden = false;
    helloTitle.textContent = "Вход через Windows Hello";
    helloText.hidden = false;
    helloText.textContent = lockedHelloText;
    helloSubmit.hidden = false;
    return;
  }
  if (!fresh) return;
  desktop.helloAvailability().then((availability) => {
    if (request !== helloRequest) return;
    renderFreshHello(availability);
  }).catch(() => {
    if (request === helloRequest) renderFreshHello({ available: false, code: "UNAVAILABLE" });
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || (state && state.mode === "windows-hello")) return;
  if (submit.disabled) return;
  if (!state?.configured && password.value !== confirm.value) {
    error.textContent = "Мастер-пароли не совпадают.";
    confirm.focus();
    return;
  }
  const value = password.value;
  password.value = "";
  confirm.value = "";
  error.textContent = "";
  busy = true;
  submit.disabled = true;
  recover.disabled = true;
  helloSubmit.disabled = true;
  form.setAttribute("aria-busy", "true");
  submit.textContent = "Открываем хранилище…";
  try {
    const result = await (event.submitter === recover ? desktop.recover(value) : desktop.unlock(value));
    if (result?.error) error.textContent = result.error;
  } catch {
    error.textContent = "Служба Plane недоступна.";
  } finally {
    busy = false;
    form.setAttribute("aria-busy", "false");
    recover.disabled = false;
    await showState();
    focusPrimary();
  }
});

helloSubmit.addEventListener("click", async () => {
  if (busy) return;
  const creating = state && !state.configured && state.mode !== "windows-hello";
  password.value = "";
  confirm.value = "";
  error.textContent = "";
  busy = true;
  submit.disabled = true;
  recover.disabled = true;
  helloSubmit.disabled = true;
  form.setAttribute("aria-busy", "true");
  helloSubmit.textContent = creating ? "Создаём хранилище…" : "Ожидаем подтверждение…";
  try {
    const result = await desktop.unlockHello();
    if (result?.error) error.textContent = result.error;
  } catch {
    error.textContent = "Служба Plane недоступна.";
  } finally {
    busy = false;
    form.setAttribute("aria-busy", "false");
    recover.disabled = false;
    await showState();
    focusPrimary();
  }
});

document.getElementById("minimize").addEventListener("click", desktop.minimize);
document.getElementById("close").addEventListener("click", desktop.close);
showState().then(() => {
  if (!busy) focusPrimary();
}).catch(() => { error.textContent = "Служба Plane недоступна."; });
