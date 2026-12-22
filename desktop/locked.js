const desktop = window.planeDesktop;
/** @param {string} id @returns {HTMLElement} */
const element = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const form = /** @type {HTMLFormElement} */ (element("unlock"));
const title = element("title");
const intro = element("intro");
const password = /** @type {HTMLInputElement} */ (element("password"));
const passwordLabel = element("password-label");
const confirm = /** @type {HTMLInputElement} */ (element("confirm"));
const confirmLabel = element("confirm-label");
const confirmField = element("confirm-field");
const submit = /** @type {HTMLButtonElement} */ (element("submit"));
const recover = /** @type {HTMLButtonElement} */ (element("recover"));
const error = element("error");
const setup = element("setup");
const legacy = element("legacy");
const hello = element("hello");
const helloTitle = element("hello-title");
const helloText = element("hello-text");
const helloSubmit = /** @type {HTMLButtonElement} */ (element("hello-submit"));
const helloNote = element("hello-note");

/** @type {Record<string, string>} */
const BASE_LOCK = {
  documentTitle: "Хранилище Plane",
  titleLocked: "Хранилище заблокировано",
  titleSetup: "Защитите хранилище Plane",
  setupHint: "Рекомендуется мастер-пароль из 12 или более символов. Plane не сможет восстановить пароль.",
  lockedHint: "Введите мастер-пароль, чтобы открыть локальное хранилище.",
  passwordLabel: "Мастер-пароль",
  confirmLabel: "Повторите мастер-пароль",
  legacyHint: "В старом файле .env могут оставаться реквизиты Telegram и прокси.",
  unlock: "Разблокировать",
  create: "Создать хранилище",
  recover: "Восстановить копию миграции",
  opening: "Открываем хранилище…",
  setupMismatch: "Мастер-пароли не совпадают.",
  serviceUnavailable: "Служба Plane недоступна.",
  controls: "Управление окном",
  minimize: "Свернуть",
  close: "Закрыть Plane",
  helloTitleLocked: "Вход через Windows Hello",
  helloTitleSetup: "Пропустить создание пароля",
  helloCreateText: "Windows Hello запросит PIN, отпечаток или лицо при каждом открытии. Ключ привязан к профилю Windows. При потере профиля, сбросе Windows Hello или восстановлении войти без пароля нельзя — резервной копии пароля нет.",
  helloLockedText: "Подтвердите вход через Windows Hello (PIN, отпечаток или лицо). Без подтверждения ключ не расшифровывается. Мастер-пароль не создавался, восстановление без ключа Windows Hello невозможно.",
  helloUnlock: "Разблокировать с Windows Hello",
  helloSkip: "Пропустить и использовать Windows Hello",
  helloCreating: "Создаём хранилище…",
  helloWaiting: "Ожидаем подтверждение…",
  helloUnavailable: "Windows Hello недоступен.",
  helloCreatePasswordHint: "Создайте мастер-пароль.",
  helloReasonNotConfigured: "Windows Hello не настроен в этом профиле Windows.",
  helloReasonNotSupported: "Windows Hello не поддерживается на этом компьютере.",
  helloReasonDisabledByPolicy: "Windows Hello отключён политикой Windows.",
  helloReasonDeviceBusy: "Устройство Windows Hello сейчас занято.",
  helloReasonUnsupportedPlatform: "Windows Hello доступен только в Windows.",
  helloReasonUnavailable: "Windows Hello сейчас недоступен.",
};

/** @type {Record<string, Record<string, string>>} */
const LOCALE_LOCK = {
  en: {
    lockedHint: "Enter your master password to open the local vault.",
    helloTitleLocked: "Sign in with Windows Hello",
    helloTitleSetup: "Skip password creation",
    helloCreateText: "Windows Hello will ask for your PIN, fingerprint or face each time you open Plane. The key is bound to your Windows profile. If the profile is lost, Windows Hello is reset, or you need recovery, you cannot sign in without a password — there is no password backup.",
    helloLockedText: "Confirm sign-in with Windows Hello (PIN, fingerprint or face). The key is not decrypted without confirmation. No master password was created, and recovery without the Windows Hello key is impossible.",
    helloUnlock: "Unlock with Windows Hello",
    helloSkip: "Skip and use Windows Hello",
    helloCreating: "Creating vault…",
    helloWaiting: "Waiting for confirmation…",
    helloUnavailable: "Windows Hello is unavailable.",
    helloCreatePasswordHint: "Create a master password.",
    helloReasonNotConfigured: "Windows Hello is not set up for this Windows profile.",
    helloReasonNotSupported: "Windows Hello is not supported on this computer.",
    helloReasonDisabledByPolicy: "Windows Hello is disabled by Windows policy.",
    helloReasonDeviceBusy: "The Windows Hello device is busy.",
    helloReasonUnsupportedPlatform: "Windows Hello is only available on Windows.",
    helloReasonUnavailable: "Windows Hello is currently unavailable.",
  },
  es: {
    lockedHint: "Introduce tu contraseña maestra para abrir la bóveda local.",
    helloTitleLocked: "Acceder con Windows Hello",
    helloTitleSetup: "Omitir la creación de contraseña",
    helloCreateText: "Windows Hello pedirá tu PIN, huella o rostro cada vez que abras Plane. La clave está vinculada a tu perfil de Windows. Si pierdes el perfil, restableces Windows Hello o necesitas recuperación, no podrás entrar sin contraseña: no hay copia de seguridad de la contraseña.",
    helloLockedText: "Confirma el acceso con Windows Hello (PIN, huella o rostro). La clave no se descifra sin confirmación. No se creó una contraseña maestra y la recuperación sin la clave de Windows Hello es imposible.",
    helloUnlock: "Desbloquear con Windows Hello",
    helloSkip: "Omitir y usar Windows Hello",
    helloCreating: "Creando bóveda…",
    helloWaiting: "Esperando confirmación…",
    helloUnavailable: "Windows Hello no está disponible.",
    helloCreatePasswordHint: "Crea una contraseña maestra.",
    helloReasonNotConfigured: "Windows Hello no está configurado en este perfil de Windows.",
    helloReasonNotSupported: "Windows Hello no es compatible con este equipo.",
    helloReasonDisabledByPolicy: "Windows Hello está deshabilitado por la directiva de Windows.",
    helloReasonDeviceBusy: "El dispositivo de Windows Hello está ocupado.",
    helloReasonUnsupportedPlatform: "Windows Hello solo está disponible en Windows.",
    helloReasonUnavailable: "Windows Hello no está disponible en este momento.",
  },
  "zh-CN": {
    lockedHint: "输入主密码以打开本地保险库。",
    helloTitleLocked: "使用 Windows Hello 登录",
    helloTitleSetup: "跳过创建密码",
    helloCreateText: "每次打开 Plane 时，Windows Hello 都会要求输入 PIN、指纹或面部识别。密钥绑定到你的 Windows 配置文件。如果配置文件丢失、重置 Windows Hello 或需要恢复，将无法在没有密码的情况下登录——没有密码备份。",
    helloLockedText: "请使用 Windows Hello（PIN、指纹或面部）确认登录。未确认时不会解密密钥。未创建主密码，没有 Windows Hello 密钥将无法恢复。",
    helloUnlock: "使用 Windows Hello 解锁",
    helloSkip: "跳过并使用 Windows Hello",
    helloCreating: "正在创建保险库…",
    helloWaiting: "正在等待确认…",
    helloUnavailable: "Windows Hello 不可用。",
    helloCreatePasswordHint: "请创建主密码。",
    helloReasonNotConfigured: "此 Windows 配置文件未设置 Windows Hello。",
    helloReasonNotSupported: "此计算机不支持 Windows Hello。",
    helloReasonDisabledByPolicy: "Windows 策略已禁用 Windows Hello。",
    helloReasonDeviceBusy: "Windows Hello 设备当前正忙。",
    helloReasonUnsupportedPlatform: "Windows Hello 仅在 Windows 上可用。",
    helloReasonUnavailable: "Windows Hello 当前不可用。",
  },
};

/** @type {Record<string, string>} */
const HELLO_REASONS = {
  NOT_CONFIGURED: "helloReasonNotConfigured",
  NOT_SUPPORTED: "helloReasonNotSupported",
  DISABLED_BY_POLICY: "helloReasonDisabledByPolicy",
  DEVICE_BUSY: "helloReasonDeviceBusy",
  UNSUPPORTED_PLATFORM: "helloReasonUnsupportedPlatform",
};

/** @type {PlaneDesktopVaultState | null | undefined} */
let state;
/** @type {{ locale: string, lock: Record<string, string>, errors: Record<string, string> }} */
let bundle = { locale: "ru", lock: {}, errors: {} };
let helloRequest = 0;
let busy = false;

/** @returns {Record<string, string>} */
function lockText() {
  const locale = bundle.locale || "ru";
  return { ...BASE_LOCK, ...(LOCALE_LOCK[locale] || {}), ...bundle.lock };
}

/** @param {unknown} code @param {string} [fallback] @returns {string} */
function errorText(code, fallback = "") {
  const errors = bundle.errors || {};
  if (typeof code === "string" && code && typeof errors[code] === "string") return errors[code];
  if (typeof fallback === "string" && fallback) return fallback;
  return typeof code === "string" ? code : "";
}

/** @param {unknown} code @param {string} [fallback] */
function showError(code, fallback = "") {
  const text = errorText(code, fallback);
  if (error.textContent !== text) error.textContent = text;
}

/** @param {string} message */
function showMessage(message) {
  if (error.textContent !== message) error.textContent = message;
}

function applyStrings() {
  const lock = lockText();
  if (document.documentElement) document.documentElement.lang = bundle.locale || "ru";
  if (typeof document.querySelectorAll !== "function") return;
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const element = /** @type {HTMLElement} */ (node);
    const key = element.dataset && element.dataset.i18n;
    const value = key === undefined ? undefined : lock[key];
    if (typeof value === "string") element.textContent = value;
  }
  for (const node of document.querySelectorAll("[data-i18n-aria]")) {
    const element = /** @type {HTMLElement} */ (node);
    const key = element.dataset && element.dataset.i18nAria;
    const value = key === undefined ? undefined : lock[key];
    if (typeof value === "string" && typeof element.setAttribute === "function") {
      element.setAttribute("aria-label", value);
      if (typeof element.hasAttribute === "function" && element.hasAttribute("title")) {
        element.setAttribute("title", value);
      }
    }
  }
}

function focusPrimary() {
  if (state && state.configured && state.mode === "windows-hello") helloSubmit.focus();
  else password.focus();
}

/** @param {{ available?: boolean, code?: string } | null | undefined} availability */
function renderFreshHello(availability) {
  const lock = lockText();
  hello.hidden = false;
  if (availability?.available === true) {
    helloTitle.hidden = false;
    helloTitle.textContent = lock.helloTitleSetup;
    helloText.hidden = false;
    helloText.textContent = lock.helloCreateText;
    helloSubmit.hidden = false;
    helloSubmit.disabled = busy;
    helloSubmit.textContent = lock.helloSkip;
    helloNote.hidden = true;
    helloNote.textContent = "";
    return;
  }
  helloTitle.hidden = true;
  helloText.hidden = true;
  helloTitle.textContent = "";
  helloText.textContent = "";
  helloSubmit.hidden = true;
  helloSubmit.textContent = "";
  helloNote.hidden = false;
  const reason = lock[HELLO_REASONS[availability?.code ?? ""]] || lock.helloReasonUnavailable;
  helloNote.textContent = `${lock.helloUnavailable} ${reason} ${lock.helloCreatePasswordHint}`;
}

async function loadState(attempts = 5) {
  try {
    return await desktop.vaultState();
  } catch (failure) {
    if (attempts <= 0 || typeof setTimeout !== "function") throw failure;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return loadState(attempts - 1);
  }
}

async function showState() {
  const next = await loadState();
  if (!next) return;
  state = next;
  const text = state.text && typeof state.text === "object" ? state.text : {};
  bundle = {
    locale: state.locale || "ru",
    lock: text.lock && typeof text.lock === "object" ? text.lock : {},
    errors: text.errors && typeof text.errors === "object" ? text.errors : {},
  };
  applyStrings();
  const lock = lockText();
  const existingHello = state.configured && state.mode === "windows-hello";
  const creating = !state.configured && !existingHello;
  const fresh = creating && Boolean(state.fresh);
  const request = ++helloRequest;
  title.textContent = creating ? lock.titleSetup : lock.titleLocked;
  intro.hidden = creating || existingHello;
  form.setAttribute("data-mode", existingHello ? "hello" : creating ? "create" : "locked");
  setup.hidden = !creating;
  passwordLabel.hidden = existingHello;
  password.hidden = existingHello;
  password.required = !existingHello;
  confirmLabel.hidden = !creating;
  confirm.hidden = !creating;
  confirm.required = creating;
  if (confirmField) confirmField.hidden = !creating;
  password.autocomplete = creating ? "new-password" : "current-password";
  legacy.hidden = !state.legacySettings || existingHello;
  submit.hidden = existingHello;
  recover.hidden = !state.canRecover || existingHello;
  submit.textContent = creating ? lock.create : lock.unlock;
  submit.disabled = busy;
  recover.disabled = busy;
  hello.hidden = true;
  helloTitle.hidden = true;
  helloTitle.textContent = "";
  helloText.hidden = true;
  helloText.textContent = "";
  helloSubmit.hidden = true;
  helloSubmit.textContent = "";
  helloNote.hidden = true;
  helloNote.textContent = "";
  helloSubmit.disabled = busy;
  if (existingHello) {
    hello.hidden = false;
    helloTitle.hidden = false;
    helloTitle.textContent = lock.helloTitleLocked;
    helloText.hidden = false;
    helloText.textContent = lock.helloLockedText;
    helloSubmit.hidden = false;
    helloSubmit.textContent = lock.helloUnlock;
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
  const submitter = /** @type {SubmitEvent} */ (event).submitter;
  event.preventDefault();
  if (busy || (state?.configured && state.mode === "windows-hello")) return;
  const action = submitter === recover ? "recover" : "unlock";
  if (action === "recover" ? recover.disabled : submit.disabled) return;
  const lock = lockText();
  if (!state?.configured && password.value !== confirm.value) {
    password.value = "";
    confirm.value = "";
    showMessage(lock.setupMismatch);
    password.focus();
    return;
  }
  const value = password.value;
  password.value = "";
  confirm.value = "";
  showMessage("");
  busy = true;
  submit.disabled = true;
  recover.disabled = true;
  helloSubmit.disabled = true;
  form.setAttribute("aria-busy", "true");
  submit.textContent = lock.opening;
  try {
    const result = await (action === "recover" ? desktop.recover(value) : desktop.unlock(value));
    if (result?.error) showError(result.error, result.message);
  } catch {
    showMessage(lockText().serviceUnavailable);
  } finally {
    busy = false;
    form.setAttribute("aria-busy", "false");
    recover.disabled = false;
    await showState().catch(() => showMessage(lockText().serviceUnavailable));
    focusPrimary();
  }
});

helloSubmit.addEventListener("click", async () => {
  if (busy) return;
  const lock = lockText();
  const existingHello = state?.configured && state.mode === "windows-hello";
  password.value = "";
  confirm.value = "";
  showMessage("");
  busy = true;
  submit.disabled = true;
  recover.disabled = true;
  helloSubmit.disabled = true;
  form.setAttribute("aria-busy", "true");
  helloSubmit.textContent = existingHello ? lock.helloWaiting : lock.helloCreating;
  try {
    const result = await desktop.unlockHello();
    if (result?.error) showError(result.error, result.message);
  } catch {
    showMessage(lockText().serviceUnavailable);
  } finally {
    busy = false;
    form.setAttribute("aria-busy", "false");
    recover.disabled = false;
    await showState().catch(() => showMessage(lockText().serviceUnavailable));
    focusPrimary();
  }
});

// @ts-ignore -- the locked-window contract test checks these exact statements
document.getElementById("minimize").addEventListener("click", desktop.minimize);
// @ts-ignore -- the locked-window contract test checks these exact statements
document.getElementById("close").addEventListener("click", desktop.close);
showState().then(() => {
  if (!busy) focusPrimary();
}).catch(() => {
  showMessage(lockText().serviceUnavailable);
});
