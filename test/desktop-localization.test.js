import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  backupConfirmation, backupExportSaveDialog, backupIncludesText, diagnosticsSaveDialog, exportOptionsProblem,
  passwordProblem, restoreConfirmation, restoreFailureDialog, restoreOpenDialog, sessionExportConfirmation,
  sessionExportName, sessionExportSaveDialog, sessionsConfirmation, syncedPathDialog,
} from "../desktop/backup-dialogs.mjs";
import {
  createHelloVaultKey, unlockVaultKey, unlockVaultKeyHello,
} from "../desktop/vault-key.mjs";
import { desktopDialogs, desktopErrorFor, desktopErrors, desktopLocales, desktopTextFor, formatDesktopMessage } from "../desktop-text.js";
import { uiText } from "../ui-text.js";
import { temporaryDirectory } from "./fixtures.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nonRussian = ["en", "es", "zh-CN"];
const cyrillic = /[А-Яа-яЁё]/;

function flatten(value, prefix = "", out = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, `${prefix}[${index}]`, out));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, out);
  } else {
    out.push([prefix, value]);
  }
  return out;
}

/** @param {string} expected */
function rejectsWithCode(expected) {
  return (/** @type {unknown} */ error) => {
    const failure = /** @type {Error & { code?: string }} */ (error);
    assert.equal(failure.code, expected);
    assert.equal(failure.message, desktopErrorFor(expected, "ru"));
    return true;
  };
}

test("desktop error strings and dialogs are complete for all four locales", () => {
  assert.deepEqual(Object.keys(desktopDialogs).sort(), [...desktopLocales].sort());
  assert.deepEqual(desktopLocales, ["ru", "en", "es", "zh-CN"]);
  const errorKeys = Object.keys(desktopErrors).sort();
  assert.ok(errorKeys.length >= 60);
  for (const locale of desktopLocales) {
    assert.deepEqual(Object.keys(desktopErrors).sort(), errorKeys, locale);
  }
  for (const [code, messages] of Object.entries(desktopErrors)) {
    for (const locale of desktopLocales) {
      assert.equal(typeof messages[locale], "string", `${code}:${locale}`);
      assert.ok(messages[locale].trim().length > 0, `${code}:${locale}`);
      assert.equal(uiText[locale].errors[code], messages[locale], `uiText ${locale}:${code}`);
      if (locale !== "ru") assert.doesNotMatch(messages[locale], cyrillic, `${locale}:${code}`);
    }
  }
  const dialogShape = flatten(desktopDialogs.ru).map(([key]) => key);
  for (const locale of desktopLocales) {
    const entries = flatten(desktopDialogs[locale]);
    assert.deepEqual(entries.map(([key]) => key), dialogShape, locale);
    for (const [key, value] of entries) {
      assert.equal(typeof value, "string", `${locale}.${key}`);
      assert.ok(value.trim().length > 0, `${locale}.${key}`);
      if (locale !== "ru") assert.doesNotMatch(value, cyrillic, `${locale}.${key}`);
    }
  }
  assert.equal(formatDesktopMessage("{{count}} / {{missing}}", { count: 2 }), "2 / {{missing}}");
  assert.equal(desktopTextFor("unknown").syncedPath.title, desktopDialogs.ru.syncedPath.title);
  assert.equal(desktopErrorFor("VAULT_HELLO_CANCELLED", "en"), desktopErrors.VAULT_HELLO_CANCELLED.en);
});

test("backup confirmation, validation helpers and native dialog options follow the active locale", () => {
  assert.equal(passwordProblem(""), "Введите пароль резервной копии.");
  assert.equal(passwordProblem("short", { forCreation: true }),
    "Пароль резервной копии должен содержать не менее 8 символов.");
  assert.equal(exportOptionsProblem({ sessions: "yes", credentials: false, proxy: false }, "Long-enough"),
    "Проверьте состав резервной копии.");
  assert.equal(backupIncludesText({ sessions: true, credentials: true, proxy: true }),
    "профили и локальные метки Plane, API ID и API Hash, настройки прокси, действующие сессии Telegram");
  assert.equal(backupConfirmation({ sessions: false, credentials: false, proxy: false }).message,
    "Создать зашифрованную резервную копию Plane?");

  const options = { sessions: true, credentials: true, proxy: true, accounts: ["101", "103"] };
  for (const locale of nonRussian) {
    const badPassword = passwordProblem("short", { forCreation: true, locale });
    assert.equal(badPassword, desktopErrorFor("BACKUP_PASSWORD_SHORT", locale, { min: 8 }));
    assert.doesNotMatch(badPassword, cyrillic, locale);
    assert.match(passwordProblem("", { locale }), /\S/, locale);
    assert.doesNotMatch(passwordProblem("", { locale }), cyrillic, locale);
    const problems = [
      exportOptionsProblem({ sessions: "yes", credentials: false, proxy: false }, "Long-enough", { locale }),
      exportOptionsProblem({ sessions: false, credentials: false, proxy: false, accounts: [] }, "Long-enough", { locale }),
      exportOptionsProblem({ sessions: false, credentials: false, proxy: false, accounts: "101" }, "Long-enough", { locale }),
      exportOptionsProblem({
        sessions: false, credentials: false, proxy: false,
        accounts: Array.from({ length: 201 }, (_, index) => String(1000 + index)),
      }, "Long-enough", { locale }),
    ];
    for (const problem of problems) {
      assert.ok(problem, locale);
      assert.doesNotMatch(problem, cyrillic, `${locale}: ${problem}`);
    }
    assert.match(problems[3], /200/, locale);
    assert.doesNotMatch(backupIncludesText(options, locale), cyrillic, locale);
    const backup = backupConfirmation(options, locale);
    assert.match(backup.message, /2/, locale);
    assert.match(backup.detail, /2/, locale);
    assert.doesNotMatch(backup.message + backup.detail, cyrillic, locale);
    const sessions = sessionsConfirmation(options, locale);
    assert.match(sessions.message, /2/, locale);
    assert.doesNotMatch(sessions.message + sessions.detail, cyrillic, locale);
    const dialogs = [
      syncedPathDialog(locale),
      sessionExportConfirmation("session", locale),
      sessionExportConfirmation("tdata", locale),
      restoreConfirmation(locale),
      restoreFailureDialog("localized error", { restored: true, locale }),
      restoreFailureDialog("localized error", { recoveryFailed: true, locale }),
      restoreFailureDialog("localized error", { locale }),
      sessionExportSaveDialog("session", locale),
      sessionExportSaveDialog("tdata", locale),
      backupExportSaveDialog(locale),
      restoreOpenDialog(locale),
      diagnosticsSaveDialog(locale),
    ];
    for (const dialog of dialogs) {
      for (const [key, value] of flatten(dialog)) {
        if (typeof value === "string" && value !== "localized error") {
          assert.doesNotMatch(value, cyrillic, `${locale}.${key}`);
        }
      }
    }
    assert.match(sessionExportConfirmation("tdata", locale).message, /tdata/, locale);
    assert.match(restoreConfirmation(locale).message, /\S/, locale);
    assert.equal(backupExportSaveDialog(locale).filters[0].extensions[0], "planebackup");
    assert.equal(restoreOpenDialog(locale).properties[0], "openFile");
    assert.equal(diagnosticsSaveDialog(locale).filters[0].extensions[0], "zip");
    assert.throws(() => sessionExportName("legacy", new Date(), locale), (error) => {
      const failure = /** @type {Error & { code?: string }} */ (error);
      assert.equal(failure.code, "EXPORT_FORMAT_UNKNOWN");
      assert.doesNotMatch(failure.message, cyrillic, locale);
      return true;
    });
  }
  assert.equal(sessionExportSaveDialog("tdata", "en").filters[0].name, "tdata archive for Telegram Desktop");
  assert.equal(restoreFailureDialog("boom", { locale: "es" }).detail, desktopDialogs.es.restore.detailUnchanged);
});

test("desktop dialog, service and vault modules contain no raw Russian UI literals", async () => {
  for (const file of [
    "desktop/main.mjs", "desktop/backup-dialogs.mjs", "desktop/service.mjs", "desktop/vault-key.mjs",
  ]) {
    const source = await readFile(join(root, file), "utf8");
    assert.doesNotMatch(source, cyrillic, `${file} must get user-facing strings from desktop-text.js/ui-text.js`);
  }
  const main = await readFile(join(root, "desktop/main.mjs"), "utf8");
  for (const marker of [
    "syncedPathDialog(uiLocale)", "sessionExportConfirmation(format, uiLocale)", "sessionExportSaveDialog(format, uiLocale)",
    "backupConfirmation(normalized, uiLocale)", "sessionsConfirmation(normalized, uiLocale)",
    "backupExportSaveDialog(uiLocale)", "restoreOpenDialog(uiLocale)", "restoreConfirmation(uiLocale)",
    "restoreFailureDialog(restoreError", "diagnosticsSaveDialog(uiLocale)", "lockedFailure(code)",
  ]) assert.ok(main.includes(marker), `desktop/main.mjs must use ${marker}`);
});

test("vault-key failures carry stable codes with localized dictionary messages", async (t) => {
  const directory = await temporaryDirectory(t);
  const values = new Map();
  let handles = 0;
  const safeStorage = {
    async isAsyncEncryptionAvailable() { return true; },
    async encryptStringAsync(value) {
      const handle = Buffer.from(`synthetic-handle-${++handles}`);
      values.set(handle.toString("base64"), value);
      return handle;
    },
    async decryptStringAsync(handle) {
      return { result: values.get(handle.toString("base64")) ?? "", shouldReEncrypt: false };
    },
  };
  await assert.rejects(
    () => unlockVaultKey({ directory, password: "short", safeStorage }),
    rejectsWithCode("VAULT_PASSWORD_SHORT"),
  );
  await assert.rejects(
    () => unlockVaultKeyHello({ directory, safeStorage, helloProvider: {} }),
    rejectsWithCode("VAULT_NOT_CONFIGURED"),
  );
  const password = "Synthetic correct password";
  const key = await unlockVaultKey({ directory, password, safeStorage });
  key.fill(0);
  await assert.rejects(
    () => unlockVaultKey({ directory, password: "Wrong synthetic password", safeStorage }),
    rejectsWithCode("VAULT_WRONG_PASSWORD"),
  );
  await assert.rejects(
    () => unlockVaultKeyHello({ directory, safeStorage, helloProvider: {} }),
    rejectsWithCode("VAULT_PASSWORD_REQUIRED"),
  );
  await assert.rejects(
    () => createHelloVaultKey({ directory, safeStorage, helloProvider: {} }),
    rejectsWithCode("VAULT_HELLO_ALREADY_CONFIGURED"),
  );

  const fresh = await temporaryDirectory(t);
  await assert.rejects(
    () => createHelloVaultKey({
      directory: fresh, safeStorage,
      helloProvider: { availability: async () => ({ available: false, code: "NOT_CONFIGURED" }) },
    }),
    rejectsWithCode("VAULT_HELLO_NOT_CONFIGURED"),
  );
  await assert.rejects(
    () => createHelloVaultKey({
      directory: fresh, safeStorage,
      helloProvider: {
        availability: async () => ({ available: true }),
        protectSecret: async () => { throw Object.assign(new Error("synthetic cancelled"), { code: "CANCELLED" }); },
      },
    }),
    rejectsWithCode("VAULT_HELLO_CANCELLED"),
  );
  for (const locale of nonRussian) {
    assert.doesNotMatch(uiText[locale].errors.VAULT_HELLO_CANCELLED, cyrillic, locale);
    assert.doesNotMatch(uiText[locale].errors.VAULT_HELLO_ALREADY_CONFIGURED, cyrillic, locale);
  }
});

test("desktop service reports stable codes for invalid startup parameters and missing keys", { timeout: 30_000 }, async (t) => {
  const runtime = process.execPath;
  const servicePath = join(root, "desktop", "service.mjs");
  async function startOnce(payload) {
    const directory = await temporaryDirectory(t);
    const child = fork(servicePath, [], {
      execPath: runtime, execArgv: [], cwd: root,
      env: { ...process.env, PLANE_DATA_DIR: directory },
      stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
    });
    return await new Promise((resolvePromise, rejectPromise) => {
      let failure = null;
      const timer = setTimeout(() => {
        child.kill();
        rejectPromise(new Error("Timed out waiting for the desktop service failure"));
      }, 15_000);
      child.on("message", (message) => {
        const typed = /** @type {any} */ (message);
        if (typed?.ready === true) {
          child.send(payload);
        } else if (typed && typeof typed.code === "string") {
          failure = typed;
        }
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectPromise(error);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        if (!failure) rejectPromise(new Error("Desktop service exited without a coded failure"));
        else resolvePromise(failure);
      });
    });
  }
  const missingKey = await startOnce({ token: "synthetic-token", keyBytes: [] });
  assert.equal(missingKey.code, "VAULT_KEY_NOT_RECEIVED");
  assert.equal(missingKey.error, uiText.ru.errors.VAULT_KEY_NOT_RECEIVED);

  const invalidRestore = await startOnce({
    token: "synthetic-token", keyBytes: Array(32).fill(1),
    restore: { path: "", password: "" },
  });
  assert.equal(invalidRestore.code, "VAULT_RESTORE_PARAMS_INVALID");
  assert.equal(invalidRestore.error, uiText.ru.errors.VAULT_RESTORE_PARAMS_INVALID);
});
