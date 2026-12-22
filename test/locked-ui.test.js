import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const ids = [
  "unlock", "title", "password", "password-label", "confirm", "confirm-label", "submit", "recover", "error",
  "setup", "legacy", "hello", "hello-title", "hello-text", "hello-submit", "hello-note", "minimize", "close",
];

function element(id) {
  return {
    id,
    hidden: false,
    textContent: "",
    value: "",
    disabled: id === "submit",
    required: false,
    autocomplete: "",
    focused: false,
    attributes: {},
    listeners: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    focus() { this.focused = true; },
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
  const document = {
    getElementById(id) {
      const found = elements[id];
      if (!found) throw new Error("Unknown element #" + id);
      return found;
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
  await ui.submitPassword();
  assert.deepEqual(calls.unlock, ["Synthetic master password"]);
  assert.equal(elements.password.value, "");
  assert.equal(elements.confirm.value, "");
  assert.equal(elements.error.textContent, "");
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
  assert.equal(elements.confirm.focused, true);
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

test("locked page keeps the strict CSP, password labels and existing warnings", async () => {
  const html = await readFile(new URL("../desktop/locked.html", import.meta.url), "utf8");
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.match(html, /<label id="password-label" for="password">Мастер-пароль<\/label>/);
  assert.match(html, /Повторите мастер-пароль/);
  assert.match(html, /Рекомендуется мастер-пароль из 12 или более символов/);
  assert.match(html, /Plane не сможет восстановить пароль/);
  assert.match(html, /В старом файле \.env могут оставаться реквизиты Telegram и прокси/);
  assert.match(html, /Восстановить копию миграции/);
  assert.equal(html.includes("<script src=") || html.includes("<script defer src=\"locked.js\">"), true);
});
