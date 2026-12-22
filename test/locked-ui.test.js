import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { uiText } from "../ui-text.js";

const ids = [
  "unlock", "title", "password", "password-label", "confirm", "confirm-label", "submit", "recover", "error",
  "setup", "legacy", "hello", "hello-title", "hello-text", "hello-submit", "hello-note", "minimize", "close",
  "intro", "confirm-field",
];
const i18nKeys = {
  title: "titleLocked",
  intro: "lockedHint",
  setup: "setupHint",
  "password-label": "passwordLabel",
  "confirm-label": "confirmLabel",
  legacy: "legacyHint",
  submit: "unlock",
  recover: "recover",
};
const ariaKeys = { minimize: "minimize", close: "close" };

function element(id) {
  const dataset = {};
  if (i18nKeys[id]) dataset.i18n = i18nKeys[id];
  if (ariaKeys[id]) dataset.i18nAria = ariaKeys[id];
  const attributes = id === "minimize" || id === "close"
    ? { title: id === "minimize" ? "Свернуть" : "Закрыть Plane" }
    : {};
  return {
    id,
    hidden: false,
    textContent: "",
    value: "",
    disabled: id === "submit",
    required: false,
    autocomplete: "",
    focused: false,
    dataset,
    attributes,
    listeners: {},
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    focus() { this.focused = true; },
    scrollIntoView() {},
  };
}

async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

async function mount(state, overrides = {}) {
  const calls = { unlock: [], recover: [], unlockHello: 0, availability: 0, minimize: 0, close: 0 };
  const elements = Object.fromEntries(ids.map((id) => [id, element(id)]));
  const documentTitle = element("document-title");
  documentTitle.dataset.i18n = "documentTitle";
  const titleNode = documentTitle;
  const controlsNode = element("window-controls");
  controlsNode.dataset.i18nAria = "controls";
  const document = {
    documentElement: { lang: "ru" },
    getElementById(id) {
      const found = elements[id];
      if (!found) throw new Error("Unknown element #" + id);
      return found;
    },
    querySelectorAll(selector) {
      const nodes = [...Object.values(elements), titleNode, controlsNode];
      if (selector === "[data-i18n]") return nodes.filter((node) => node.dataset.i18n);
      if (selector === "[data-i18n-aria]") return nodes.filter((node) => node.dataset.i18nAria);
      return [];
    },
  };
  const desktop = {
    vaultState: overrides.vaultState ?? (async () => state),
    helloAvailability: async () => {
      calls.availability++;
      if (overrides.helloAvailability) return overrides.helloAvailability();
      return overrides.availability ?? { available: true };
    },
    unlock: async (value) => {
      calls.unlock.push(value);
      if (overrides.unlock) return overrides.unlock(value);
      return overrides.unlockResult ?? {};
    },
    recover: async (value) => {
      calls.recover.push(value);
      if (overrides.recover) return overrides.recover(value);
      return overrides.recoverResult ?? {};
    },
    unlockHello: async () => {
      calls.unlockHello++;
      if (overrides.unlockHello) return overrides.unlockHello();
      return overrides.helloResult ?? { error: "Подтверждение Windows Hello отменено или не выполнено." };
    },
    minimize: () => { calls.minimize++; },
    close: () => { calls.close++; },
  };
  const window = { planeDesktop: desktop };
  const code = await readFile(new URL("../desktop/locked.js", import.meta.url), "utf8");
  vm.runInNewContext(code, { window, document, console });
  await settle();
  return {
    elements,
    calls,
    document,
    titleNode,
    controls: controlsNode,
    async submitPassword({ value = "Synthetic master password", confirmation = value, submitter = elements.submit } = {}) {
      elements.password.value = value;
      elements.confirm.value = confirmation;
      await elements.unlock.listeners.submit[0]({ preventDefault() {}, submitter });
      await settle();
    },
    async clickHello() {
      await elements["hello-submit"].listeners.click[0]({ preventDefault() {} });
      await settle();
    },
  };
}

const freshState = { configured: false, mode: null, fresh: true, canRecover: false, legacySettings: false };
const lockedPasswordState = { configured: true, mode: "password", fresh: false, canRecover: true, legacySettings: true };
const lockedHelloState = { configured: true, mode: "windows-hello", fresh: false, canRecover: false, legacySettings: true };

test("fresh vault recommends a master password and explains the Windows Hello alternative", async () => {
  const ui = await mount(freshState);
  const { elements, calls } = ui;
  assert.equal(elements.title.textContent, "Защитите хранилище Plane");
  assert.equal(elements.setup.hidden, false);
  assert.match(elements.setup.textContent, /Plane не сможет восстановить пароль/);
  assert.match(elements.legacy.textContent, /В старом файле \.env могут оставаться/);
  assert.equal(elements["confirm-label"].hidden, false);
  assert.equal(elements.confirm.hidden, false);
  assert.equal(elements.submit.textContent, "Создать хранилище");
  assert.equal(elements.hello.hidden, false);
  assert.equal(elements["hello-title"].hidden, false);
  assert.equal(elements["hello-title"].textContent, "Пропустить создание пароля");
  assert.equal(elements["hello-text"].hidden, false);
  assert.match(elements["hello-text"].textContent, /при каждом открытии/);
  assert.match(elements["hello-text"].textContent, /потере профиля/);
  assert.match(elements["hello-text"].textContent, /восстановлении/);
  assert.match(elements["hello-text"].textContent, /резервной копии пароля нет/);
  assert.equal(elements["hello-submit"].hidden, false);
  assert.equal(elements["hello-submit"].textContent, "Пропустить и использовать Windows Hello");
  assert.equal(elements["hello-note"].hidden, true);
  assert.equal(elements.password.focused, true);
  assert.equal(calls.availability, 1);
  assert.equal(elements.unlock.getAttribute("data-mode"), "create");
  await ui.submitPassword();
  assert.deepEqual(calls.unlock, ["Synthetic master password"]);
  assert.equal(elements.password.value, "");
  assert.equal(elements.confirm.value, "");
  assert.equal(elements.error.textContent, "");
});

test("locking distinguishes its title, explanation and primary action from creation", async () => {
  const ui = await mount(lockedPasswordState);
  const { elements, calls } = ui;
  assert.equal(elements.title.textContent, "Хранилище заблокировано");
  assert.equal(elements.intro.hidden, false);
  assert.equal(elements.intro.textContent, "Введите мастер-пароль, чтобы открыть локальное хранилище.");
  assert.equal(elements.setup.hidden, true);
  assert.equal(elements["confirm-label"].hidden, true);
  assert.equal(elements.confirm.hidden, true);
  assert.equal(elements["confirm-field"].hidden, true);
  assert.equal(elements.password.hidden, false);
  assert.equal(elements.legacy.hidden, false);
  assert.equal(elements.submit.textContent, "Разблокировать");
  assert.equal(elements.recover.hidden, false);
  assert.equal(elements.hello.hidden, true);
  assert.equal(elements.unlock.getAttribute("data-mode"), "locked");
  assert.equal(elements.password.focused, true);
  assert.equal(calls.availability, 0);
});

test("unavailable Windows Hello leaves only the password creation path", async () => {
  const ui = await mount(freshState, { availability: { available: false, code: "NOT_CONFIGURED" } });
  const { elements, calls } = ui;
  assert.equal(elements.hello.hidden, false);
  assert.equal(elements["hello-title"].hidden, true);
  assert.equal(elements["hello-text"].hidden, true);
  assert.equal(elements["hello-submit"].hidden, true);
  assert.equal(elements["hello-note"].hidden, false);
  assert.match(elements["hello-note"].textContent, /не настроен в этом профиле Windows/);
  assert.match(elements["hello-note"].textContent, /Создайте мастер-пароль/);
  await ui.submitPassword({ value: "Synthetic fallback password", confirmation: "Synthetic fallback password" });
  assert.deepEqual(calls.unlock, ["Synthetic fallback password"]);
  assert.equal(calls.unlockHello, 0);
});

test("a cancelled Hello creation keeps the password creation path and prevents double clicks", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const ui = await mount(freshState, { unlockHello: () => pending });
  const { elements, calls } = ui;
  const click = elements["hello-submit"].listeners.click[0]();
  assert.equal(elements["hello-submit"].disabled, true);
  assert.equal(elements.submit.disabled, true);
  assert.equal(elements["hello-submit"].textContent, "Создаём хранилище…");
  await elements["hello-submit"].listeners.click[0]({ preventDefault() {} });
  assert.equal(calls.unlockHello, 1);
  finish({ error: "Подтверждение Windows Hello отменено или не выполнено." });
  await click;
  await settle();
  assert.equal(elements.error.textContent, "Подтверждение Windows Hello отменено или не выполнено.");
  assert.equal(elements["hello-submit"].disabled, false);
  assert.equal(elements.submit.disabled, false);
  assert.equal(elements.setup.hidden, false);
  assert.equal(elements["hello-submit"].textContent, "Пропустить и использовать Windows Hello");
  assert.equal(elements.password.value, "");
  assert.equal(elements.confirm.value, "");
  await ui.submitPassword({ value: "Synthetic after cancel", confirmation: "Synthetic after cancel" });
  assert.deepEqual(calls.unlock, ["Synthetic after cancel"]);
});

test("an existing Hello vault opens only through Windows Hello and never falls back to password", async () => {
  const ui = await mount(lockedHelloState, { helloResult: { error: "Подтверждение Windows Hello отменено или не выполнено." } });
  const { elements, calls } = ui;
  assert.equal(elements.title.textContent, "Хранилище заблокировано");
  assert.equal(elements.setup.hidden, true);
  assert.equal(elements["password-label"].hidden, true);
  assert.equal(elements.password.hidden, true);
  assert.equal(elements["confirm-label"].hidden, true);
  assert.equal(elements.confirm.hidden, true);
  assert.equal(elements.legacy.hidden, true);
  assert.equal(elements.submit.hidden, true);
  assert.equal(elements.recover.hidden, true);
  assert.equal(elements.hello.hidden, false);
  assert.equal(elements["hello-title"].textContent, "Вход через Windows Hello");
  assert.match(elements["hello-text"].textContent, /не расшифровывается/);
  assert.match(elements["hello-text"].textContent, /восстановление/);
  assert.equal(elements["hello-submit"].textContent, "Разблокировать с Windows Hello");
  assert.equal(elements["hello-note"].hidden, true);
  assert.equal(elements["hello-submit"].focused, true);
  assert.equal(elements.unlock.getAttribute("data-mode"), "hello");
  assert.equal(calls.availability, 0);
  await elements.unlock.listeners.submit[0]({ preventDefault() {}, submitter: elements.submit });
  await settle();
  assert.deepEqual(calls.unlock, []);
  assert.deepEqual(calls.recover, []);
  await ui.clickHello();
  assert.equal(calls.unlockHello, 1);
  assert.equal(elements.error.textContent, "Подтверждение Windows Hello отменено или не выполнено.");
  assert.equal(elements["hello-submit"].disabled, false);
  assert.equal(elements.password.hidden, true);
  assert.equal(elements.hello.hidden, false);
});

test("an existing password vault keeps the password screen, warning and recovery", async () => {
  const ui = await mount(lockedPasswordState);
  const { elements, calls } = ui;
  assert.equal(elements.title.textContent, "Хранилище заблокировано");
  assert.equal(elements.setup.hidden, true);
  assert.equal(elements["password-label"].hidden, false);
  assert.equal(elements.password.hidden, false);
  assert.equal(elements["confirm-label"].hidden, true);
  assert.equal(elements.confirm.hidden, true);
  assert.equal(elements.legacy.hidden, false);
  assert.equal(elements.submit.textContent, "Разблокировать");
  assert.equal(elements.recover.hidden, false);
  assert.equal(elements.hello.hidden, true);
  assert.equal(calls.availability, 0);
  assert.equal(elements.password.focused, true);
  await ui.submitPassword({ value: "Synthetic existing password" });
  assert.deepEqual(calls.unlock, ["Synthetic existing password"]);
  await ui.submitPassword({ value: "Synthetic recovery password", submitter: elements.recover });
  assert.deepEqual(calls.recover, ["Synthetic recovery password"]);
});

test("a missing key for an existing vault does not offer Hello and still validates the password form", async () => {
  const state = { configured: false, mode: null, fresh: false, canRecover: false, legacySettings: true };
  const ui = await mount(state);
  const { elements, calls } = ui;
  assert.equal(elements.setup.hidden, false);
  assert.equal(elements["confirm-label"].hidden, false);
  assert.equal(elements.submit.textContent, "Создать хранилище");
  assert.equal(elements.hello.hidden, true);
  assert.equal(elements.legacy.hidden, false);
  assert.equal(calls.availability, 0);
  await ui.submitPassword({ value: "Synthetic password one", confirmation: "Synthetic password two" });
  assert.equal(elements.error.textContent, "Мастер-пароли не совпадают.");
  assert.equal(elements.password.value, "");
  assert.equal(elements.confirm.value, "");
  assert.equal(elements.password.focused, true);
  assert.deepEqual(calls.unlock, []);
  await ui.submitPassword({ value: "Synthetic password one", confirmation: "Synthetic password one" });
  assert.deepEqual(calls.unlock, ["Synthetic password one"]);
});

test("window controls still call desktop actions and unavailable service is reported", async () => {
  const ui = await mount(freshState, { unlockHello: async () => { throw new Error("synthetic ipc failure"); } });
  ui.elements.minimize.listeners.click[0]();
  ui.elements.close.listeners.click[0]();
  assert.equal(ui.calls.minimize, 1);
  assert.equal(ui.calls.close, 1);
  await ui.clickHello();
  assert.equal(ui.elements.error.textContent, "Служба Plane недоступна.");
  assert.equal(ui.elements.submit.disabled, false);
});

test("a failed unlock clears both fields and never reveals the entered secret", async () => {
  const ui = await mount(lockedPasswordState, {
    unlockResult: { error: "Неверный мастер-пароль или повреждён ключ Plane." },
  });
  await ui.submitPassword({ value: "Synthetic secret one" });
  assert.equal(ui.elements.password.value, "");
  assert.equal(ui.elements.confirm.value, "");
  assert.equal(ui.elements.error.textContent, "Неверный мастер-пароль или повреждён ключ Plane.");
  assert.equal(ui.elements.error.textContent.includes("Synthetic secret one"), false);
  assert.equal(ui.elements.password.focused, true);
  assert.equal(ui.elements.submit.disabled, false);
  assert.equal(ui.elements.unlock.getAttribute("aria-busy"), "false");
});

test("a double Enter during a delayed unlock sends exactly one request and recovers after failure", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const ui = await mount(lockedPasswordState, { unlock: () => pending });
  const { elements, calls } = ui;
  elements.password.value = "Synthetic delayed secret";
  const first = elements.unlock.listeners.submit[0]({ preventDefault() {}, submitter: elements.submit });
  assert.equal(elements.submit.disabled, true);
  assert.equal(elements.recover.disabled, true);
  assert.equal(elements.unlock.getAttribute("aria-busy"), "true");
  await elements.unlock.listeners.submit[0]({ preventDefault() {}, submitter: elements.submit });
  assert.equal(calls.unlock.length, 1);
  assert.equal(elements.password.value, "");
  assert.equal(elements.submit.textContent, "Открываем хранилище…");
  finish({ error: "Неверный мастер-пароль или повреждён ключ Plane." });
  await first;
  await settle();
  assert.equal(calls.unlock.length, 1);
  assert.equal(elements.error.textContent, "Неверный мастер-пароль или повреждён ключ Plane.");
  assert.equal(elements.submit.disabled, false);
  assert.equal(elements.recover.disabled, false);
  assert.equal(elements.submit.textContent, "Разблокировать");
  assert.equal(elements.unlock.getAttribute("aria-busy"), "false");
});

test("cancelling recovery returns to the locked screen with cleared fields and no error", async () => {
  const ui = await mount(lockedPasswordState, { recoverResult: {} });
  await ui.submitPassword({ value: "Synthetic recovery secret", submitter: ui.elements.recover });
  assert.deepEqual(ui.calls.recover, ["Synthetic recovery secret"]);
  assert.deepEqual(ui.calls.unlock, []);
  assert.equal(ui.elements.password.value, "");
  assert.equal(ui.elements.confirm.value, "");
  assert.equal(ui.elements.error.textContent, "");
  assert.equal(ui.elements.submit.disabled, false);
  assert.equal(ui.elements.recover.disabled, false);
  assert.equal(ui.elements.password.focused, true);
});

test("an unavailable service or vault state is reported without blocking the fields", async () => {
  const unlockFailure = await mount(lockedPasswordState, {
    unlock: async () => { throw new Error("synthetic ipc failure"); },
  });
  await unlockFailure.submitPassword({ value: "Synthetic service secret" });
  assert.equal(unlockFailure.elements.error.textContent, "Служба Plane недоступна.");
  assert.equal(unlockFailure.elements.password.value, "");
  assert.equal(unlockFailure.elements.submit.disabled, false);
  assert.equal(unlockFailure.elements.password.focused, true);
  const stateFailure = await mount(null, {
    vaultState: async () => { throw new Error("synthetic ipc failure"); },
  });
  assert.equal(stateFailure.elements.error.textContent, "Служба Plane недоступна.");
  assert.equal(stateFailure.elements.submit.disabled, true);
});

const englishLock = {
  documentTitle: "Plane vault",
  titleLocked: "Vault locked",
  titleSetup: "Protect your Plane vault",
  setupHint: "Create a master password of 12 or more characters. Plane cannot recover the password.",
  passwordLabel: "Master password",
  confirmLabel: "Repeat master password",
  legacyHint: "The old .env file may still contain Telegram and proxy credentials.",
  unlock: "Unlock",
  create: "Create vault",
  recover: "Restore migration copy",
  opening: "Opening vault…",
  setupMismatch: "Master passwords do not match.",
  serviceUnavailable: "The Plane service is unavailable.",
  controls: "Window controls",
  minimize: "Minimize",
  close: "Close Plane",
};

test("the lock screen consumes the i18n contract for labels, aria, state and error codes", async () => {
  const state = {
    ...lockedPasswordState,
    locale: "en",
    text: { lock: englishLock, errors: { VAULT_WRONG_PASSWORD: "Wrong master password or damaged Plane key." } },
  };
  const ui = await mount(state, {
    unlockResult: { error: "VAULT_WRONG_PASSWORD", message: "Fallback message that must not be shown." },
  });
  const { elements, titleNode } = ui;
  assert.equal(ui.document.documentElement.lang, "en");
  assert.equal(titleNode.textContent, "Plane vault");
  assert.equal(elements.title.textContent, "Vault locked");
  assert.equal(elements.intro.textContent, "Enter your master password to open the local vault.");
  assert.equal(elements["password-label"].textContent, "Master password");
  assert.equal(elements.legacy.textContent, englishLock.legacyHint);
  assert.equal(elements.submit.textContent, "Unlock");
  assert.equal(elements.recover.textContent, "Restore migration copy");
  assert.equal(ui.controls.getAttribute("aria-label"), "Window controls");
  assert.equal(ui.controls.hasAttribute("title"), false);
  assert.equal(elements.minimize.getAttribute("aria-label"), "Minimize");
  assert.equal(elements.minimize.getAttribute("title"), "Minimize");
  assert.equal(elements.close.getAttribute("aria-label"), "Close Plane");
  assert.equal(elements.close.getAttribute("title"), "Close Plane");
  await ui.submitPassword({ value: "Synthetic wrong secret" });
  assert.equal(elements.error.textContent, "Wrong master password or damaged Plane key.");
  assert.equal(elements.error.textContent.includes("Fallback message"), false);
  assert.equal(elements.password.value, "");

  const fresh = {
    ...freshState,
    locale: "en",
    text: { lock: englishLock, errors: {} },
  };
  const creation = await mount(fresh);
  assert.equal(creation.elements.title.textContent, "Protect your Plane vault");
  assert.equal(creation.elements.setup.textContent, englishLock.setupHint);
  assert.equal(creation.elements["confirm-label"].textContent, "Repeat master password");
  assert.equal(creation.elements.submit.textContent, "Create vault");
  assert.equal(creation.elements["hello-title"].textContent, "Skip password creation");
  assert.match(creation.elements["hello-text"].textContent, /Windows Hello will ask/);
  assert.equal(creation.elements["hello-submit"].textContent, "Skip and use Windows Hello");
});

test("window control tooltips and the controls group label follow the selected locale", async () => {
  const cases = {
    ru: { controls: "Управление окном", minimize: "Свернуть", close: "Закрыть Plane" },
    en: { controls: "Window controls", minimize: "Minimize", close: "Close Plane" },
    es: { controls: "Controles de la ventana", minimize: "Minimizar", close: "Cerrar Plane" },
    "zh-CN": { controls: "窗口控制", minimize: "最小化", close: "关闭 Plane" },
  };
  for (const [locale, expected] of Object.entries(cases)) {
    assert.equal(uiText[locale].lock.controls, expected.controls, locale);
    assert.equal(uiText[locale].lock.minimize, expected.minimize, locale);
    assert.equal(uiText[locale].lock.close, expected.close, locale);
    const state = {
      ...lockedPasswordState,
      locale,
      text: { lock: uiText[locale].lock, errors: {} },
    };
    const ui = await mount(state);
    assert.equal(ui.document.documentElement.lang, locale);
    assert.equal(ui.controls.getAttribute("aria-label"), expected.controls, locale);
    assert.equal(ui.controls.hasAttribute("title"), false, locale);
    assert.equal(ui.elements.minimize.getAttribute("aria-label"), expected.minimize, locale);
    assert.equal(ui.elements.minimize.getAttribute("title"), expected.minimize, locale);
    assert.equal(ui.elements.close.getAttribute("aria-label"), expected.close, locale);
    assert.equal(ui.elements.close.getAttribute("title"), expected.close, locale);
  }
});

test("new lock-screen copy is available in all four locales", async () => {
  const expectations = {
    ru: ["Пропустить создание пароля", "Пропустить и использовать Windows Hello"],
    en: ["Skip password creation", "Skip and use Windows Hello"],
    es: ["Omitir la creación de contraseña", "Omitir y usar Windows Hello"],
    "zh-CN": ["跳过创建密码", "跳过并使用 Windows Hello"],
  };
  for (const [locale, [title, action]] of Object.entries(expectations)) {
    const state = {
      ...freshState,
      locale,
      text: locale === "ru"
        ? { lock: {}, errors: {} }
        : { lock: {}, errors: {} },
    };
    const ui = await mount(state);
    assert.equal(ui.document.documentElement.lang, locale);
    assert.equal(ui.elements["hello-title"].textContent, title, locale);
    assert.equal(ui.elements["hello-submit"].textContent, action, locale);
    assert.ok(ui.elements.intro.textContent.length > 0, locale);
  }
});

test("locked page keeps the strict CSP, i18n keys and existing warnings", async () => {
  const html = await readFile(new URL("../desktop/locked.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../desktop/locked.js", import.meta.url), "utf8");
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(html, /unsafe-inline|unsafe-eval/);
  assert.match(html, /<label[^>]*for="password"[^>]*data-i18n="passwordLabel"/);
  assert.match(html, /data-i18n="confirmLabel"/);
  assert.match(html, /data-i18n="setupHint"/);
  assert.match(html, /data-i18n="legacyHint"/);
  assert.match(html, /data-i18n="recover"/);
  assert.match(html, /<div class="window-controls" role="group" aria-label="Управление окном" data-i18n-aria="controls">/);
  assert.match(script, /Plane не сможет восстановить пароль/);
  assert.match(script, /В старом файле \.env могут оставаться реквизиты Telegram и прокси/);
  assert.match(script, /Восстановить копию миграции/);
  assert.match(html, /<script defer src="locked\.js"><\/script>/);
});

test("the locked screen is a compact local Plane panel with an accessible brand mark", async () => {
  const html = await readFile(new URL("../desktop/locked.html", import.meta.url), "utf8");
  assert.match(html, /<section class="panel" aria-labelledby="title">/);
  assert.match(html, /<span class="brand-mark" aria-hidden="true">/);
  assert.match(html, /<svg[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>/);
  assert.match(html, /<h1 id="title" data-i18n="titleLocked">/);
  assert.match(html, /<p id="intro" class="intro" data-i18n="lockedHint"[^>]*>/);
  assert.match(html, /<button type="submit" id="submit"[^>]*data-i18n="unlock"/);
  assert.match(html, /<button type="submit" id="recover"[^>]*hidden[^>]*data-i18n="recover"/);
  assert.doesNotMatch(html, /<(?:img|iframe|video|audio|object|embed|ul|ol)\b/i);
  assert.doesNotMatch(html, /account|аккаунт/i);
  assert.doesNotMatch(html, /(?:src|href)="(?:https?:)?\/\//i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
});

test("all locked screen resources stay local, strict-CSP and in the desktop build whitelist", async () => {
  const html = await readFile(new URL("../desktop/locked.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../desktop/locked.css", import.meta.url), "utf8");
  const script = await readFile(new URL("../desktop/locked.js", import.meta.url), "utf8");
  const staging = await readFile(new URL("../desktop/stage-files.mjs", import.meta.url), "utf8");
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'");
  const links = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(links.includes("locked.css"));
  assert.equal(links.some((href) => /^(?:https?:)?\/\//.test(href)), false);
  const scripts = [...html.matchAll(/<script\b([^>]*)>/g)];
  assert.ok(scripts.length >= 1);
  assert.ok(scripts.some((match) => /\bsrc="locked\.js"/.test(match[1]) && /\bdefer\b/.test(match[1])));
  for (const match of scripts) assert.match(match[1], /\bsrc="[a-z0-9._-]+"/);
  const assets = ["locked.html", "locked.css", "locked.js", ...links, ...scripts.map((match) => match[1].match(/\bsrc="([^"]+)"/)[1])];
  for (const asset of assets) {
    assert.ok(staging.includes(`"desktop/${asset}"`), `desktop/stage-files.mjs must package desktop/${asset}`);
  }
  assert.doesNotMatch(css, /@import|url\(\s*["']?(?:https?:)?\/\/|url\(\s*["']?data:/i);
  assert.doesNotMatch(script, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB/);
  assert.doesNotMatch(script, /["']https?:\/\//);
});

test("the locked panel uses the shared theme variables, header contract and compact scrollable layout", async () => {
  const css = await readFile(new URL("../desktop/locked.css", import.meta.url), "utf8");
  for (const token of ["--bg-canvas", "--bg-surface", "--bg-surface-strong", "--border", "--text-primary", "--text-secondary", "--text-muted", "--accent", "--accent-contrast", "--focus-ring", "--danger"]) {
    assert.ok(css.includes(`var(${token}`), `locked.css must consume ${token}`);
  }
  const header = css.match(/(?:^|\n)header\s*\{([^}]*)\}/s)?.[1] ?? "";
  for (const declaration of ["position: relative", "min-height: 50px", "box-sizing: border-box", "-webkit-app-region: drag"]) {
    assert.ok(header.includes(declaration), `header rule must include ${declaration}`);
  }
  assert.doesNotMatch(css, /header button\s*\{/);
  assert.doesNotMatch(css, /min-width:\s*35px|font-size:\s*19px/);
  assert.match(css, /max-height:\s*calc\(100dvh\s*-\s*56px\)/);
  assert.match(css, /overflow-y:\s*auto/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /focus-visible/);
  assert.doesNotMatch(css, /(?<![-a-z])(?:width|height)\s*:\s*\d{3,}px/);
});

test("form button rules stay scoped so shared header and D23 window controls keep their geometry", async () => {
  const css = await readFile(new URL("../desktop/locked.css", import.meta.url), "utf8");
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [];
  for (const match of cleaned.matchAll(/([^{}]+)\{/g)) {
    const prelude = match[1].trim().replace(/\s+/g, " ");
    if (!prelude || prelude.startsWith("@") || /^(?:from|to|\d+%)$/i.test(prelude)) continue;
    for (const selector of prelude.split(",")) selectors.push(selector.trim().replace(/\s+/g, " "));
  }
  const buttonSelectors = selectors.filter((selector) => /\bbutton\b/.test(selector));
  assert.ok(buttonSelectors.length > 0);
  for (const selector of buttonSelectors) {
    const scopedToForm = /^#unlock\b/.test(selector);
    const scopedToFallbackHeader = /^header > div:not\(\.window-controls\) button\b/.test(selector);
    assert.ok(scopedToForm || scopedToFallbackHeader, `button selector must be scoped: ${selector}`);
  }
  assert.equal(selectors.some((selector) => /^\.window-controls\b/.test(selector)), false);
  assert.doesNotMatch(css, /(?:^|\n)button(?:\s|[:.,{])/);
  const headerButton = css.match(/header > div:not\(\.window-controls\) button \{([^}]*)\}/s)?.[1] ?? "";
  assert.match(headerButton, /height:\s*27px/);
  assert.match(headerButton, /min-height:\s*0/);
  const formButton = css.match(/#unlock button \{([^}]*)\}/s)?.[1] ?? "";
  assert.match(formButton, /width:\s*100%/);
  assert.match(formButton, /min-height:\s*36px/);
});

test("motion is short, non-looping and removed under prefers-reduced-motion", async () => {
  const css = await readFile(new URL("../desktop/locked.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /infinite/i);
  const keyframes = css.match(/@keyframes\s+[\w-]+\s*\{/g) ?? [];
  assert.equal(keyframes.length, 1);
  assert.match(css, /\.panel\s*\{[^}]*animation:\s*[\w-]+\s+(\d+)ms/s);
  const animationMs = Number(css.match(/\.panel\s*\{[^}]*animation:\s*[\w-]+\s+(\d+)ms/s)[1]);
  assert.ok(animationMs >= 120 && animationMs <= 200, `panel animation ${animationMs}ms must be 120-200ms`);
  const transitions = [...css.matchAll(/transition:\s*([^;]+);/g)].map((match) => match[1].trim());
  assert.ok(transitions.length > 0, "status and controls need short transitions");
  assert.equal(transitions.some((value) => /\ball\b/.test(value)), false);
  for (const value of transitions) {
    assert.doesNotMatch(value, /\b(?:width|height|top|left|right|margin|padding)\b/);
    for (const duration of value.matchAll(/(\d+)ms/g)) {
      const ms = Number(duration[1]);
      assert.ok(ms >= 120 && ms <= 200, `transition duration ${ms}ms must be 120-200ms`);
    }
  }
  const reduced = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}\s*$/);
  assert.ok(reduced, "locked.css must honour prefers-reduced-motion");
  assert.match(reduced[1], /animation:\s*none\s*!important/);
  assert.match(reduced[1], /transition:\s*none\s*!important/);
  assert.doesNotMatch(reduced[1], /display:\s*none|visibility:\s*hidden/);
});

test("the main window is replaced by the lock screen before waiting for a slow service stop", async () => {
  const main = await readFile(new URL("../desktop/main.mjs", import.meta.url), "utf8");
  const lockStart = main.indexOf("async function lockVault(");
  assert.ok(lockStart >= 0);
  const lockEnd = main.indexOf("\nasync function unlock(", lockStart);
  const body = main.slice(lockStart, lockEnd);
  const stop = body.indexOf("const closed = stopService();");
  const clear = body.indexOf("origin = null;");
  const load = body.indexOf("await window.loadURL(lockedPage)");
  const wait = body.indexOf("await closed;");
  assert.ok(clear >= 0 && stop > clear && load > stop && wait > load,
    "lockVault must clear access and load the locked page before awaiting the service stop");
  const recover = main.slice(main.indexOf("if (recover)"), main.indexOf("if (attempt !== generation) return {};", main.indexOf("if (recover)")));
  assert.match(recover, /dialog\.showMessageBox/);
  assert.match(recover, /cancelId:\s*0/);
  assert.match(recover, /defaultId:\s*0/);
  assert.match(recover, /confirm\.response !== 1/);
});
