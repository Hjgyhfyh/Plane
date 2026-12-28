import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { test } from "node:test";
import { applyLocale, i18next, resources } from "../i18n.js";
import { languages, validLanguage } from "../language.js";
import { changeLanguage } from "../language-change.js";
import { languageIndex, menuIndexForKey, opensLanguageMenu } from "../language-menu.js";
import { loginEventText } from "../login-event-text.js";
import { startPlane } from "../plane-server.js";
import { releaseText } from "../release-text.js";
import { temporaryDirectory } from "./fixtures.js";

const locales = ["ru", "en", "es", "zh-CN"];

function assertLocaleTable(table, label) {
  assert.deepEqual(Object.keys(table).sort(), [...locales].sort(), label);
  const expected = Object.keys(table.ru).sort();
  for (const locale of locales) {
    assert.deepEqual(Object.keys(table[locale]).sort(), expected, `${label}: ${locale}`);
    for (const [key, value] of Object.entries(table[locale])) {
      assert.equal(["string", "function"].includes(typeof value), true, `${label}.${locale}.${key}`);
      if (typeof value === "string") assert.ok(value.trim().length > 0, `${label}.${locale}.${key}`);
    }
  }
}

function flatten(value, prefix = "") {
  return Object.entries(value).flatMap(([key, item]) =>
    item && typeof item === "object" ? flatten(item, `${prefix}${key}.`) : [`${prefix}${key}`]);
}

test("the language switcher uses the agreed four labels and one Chinese caption", () => {
  assert.deepEqual(languages.map(({ locale }) => locale), locales);
  assert.deepEqual(languages.map(({ name }) => name), ["RU", "EN", "ES", "简体中文"]);
  for (const locale of locales) assert.equal(validLanguage(locale), true);
  for (const invalid of ["zh", "fr", "", null, undefined]) assert.equal(validLanguage(invalid), false);
});

test("all four locales are selectable and cover every interface string", () => {
  assert.deepEqual(languages.map(({ locale }) => locale), locales);
  for (const language of languages) {
    assert.equal(validLanguage(language.locale), true);
    assert.ok(language.name.trim());
    assert.ok(language.label.trim());
    assert.ok(language.saveError.trim());
  }
  for (const value of ["", "fr", "zh", "EN", null, undefined, { locale: "ru" }]) {
    assert.equal(validLanguage(value), false);
  }
  assertLocaleTable(releaseText, "releaseText");
  assertLocaleTable(loginEventText, "loginEventText");
});

test("menu focus wraps with arrows and supports Home and End", () => {
  const count = 4;
  assert.equal(menuIndexForKey("ArrowDown", 0, count), 1);
  assert.equal(menuIndexForKey("ArrowDown", 3, count), 0);
  assert.equal(menuIndexForKey("ArrowUp", 0, count), 3);
  assert.equal(menuIndexForKey("ArrowUp", 2, count), 1);
  assert.equal(menuIndexForKey("Home", 3, count), 0);
  assert.equal(menuIndexForKey("End", 0, count), 3);
  assert.equal(menuIndexForKey("Enter", 1, count), null);
  assert.equal(menuIndexForKey("Tab", 1, count), null);
  assert.equal(menuIndexForKey("ArrowDown", 0, 0), null);
  assert.equal(menuIndexForKey("ArrowDown", 9, count), 1);
  assert.equal(languageIndex("zh-CN", languages), 3);
  assert.equal(languageIndex("unknown", languages), 0);
  assert.equal(opensLanguageMenu("ArrowDown"), true);
  assert.equal(opensLanguageMenu("ArrowUp"), true);
  assert.equal(opensLanguageMenu("Enter"), false);
});

test("a language is applied only after the preference is saved", async () => {
  const changed = [];
  const saved = [];
  const applied = [];
  const options = (overrides = {}) => ({
    current: "ru",
    saving: false,
    save: async (locale) => { saved.push(locale); },
    change: (locale) => { changed.push(locale); },
    apply: async (locale) => { applied.push(locale); },
    ...overrides,
  });

  assert.equal(await changeLanguage("es", options()), "changed");
  assert.deepEqual(saved, ["es"]);
  assert.deepEqual(changed, ["es"]);
  assert.deepEqual(applied, ["es"]);

  const failedSaved = [];
  const failedChanged = [];
  const failedApplied = [];
  const failed = await changeLanguage("es", options({
    save: async (locale) => { failedSaved.push(locale); throw new Error("save failed"); },
    change: (locale) => { failedChanged.push(locale); },
    apply: async (locale) => { failedApplied.push(locale); },
  }));
  assert.equal(failed, "failed");
  assert.deepEqual(failedSaved, ["es"]);
  assert.deepEqual(failedChanged, []);
  assert.deepEqual(failedApplied, []);

  assert.equal(await changeLanguage("ru", options()), "ignored");
  assert.equal(await changeLanguage("fr", options()), "ignored");
  assert.equal(await changeLanguage("es", options({ saving: true })), "ignored");
  assert.deepEqual(saved, ["es"]);

  const applyFailed = [];
  assert.equal(await changeLanguage("en", options({
    apply: async () => { throw new Error("apply failed"); },
  })), "changed");
  assert.deepEqual(applyFailed, []);
  assert.deepEqual(changed, ["es", "en"]);
});

test("applyLocale updates i18next and the document language for every locale", async () => {
  const previous = globalThis.document;
  const stub = { documentElement: { lang: "ru" } };
  globalThis.document = /** @type {any} */ (stub);
  try {
    for (const locale of locales) {
      assert.equal(await applyLocale(locale), locale);
      assert.equal(stub.documentElement.lang, locale);
      assert.equal(i18next.resolvedLanguage, locale);
      assert.equal(i18next.t("accounts.title"), resources[locale].translation.accounts.title);
      assert.notEqual(resources[locale].translation.common.languageSwitcher.trim(), "");
    }
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
    await applyLocale("ru");
  }
});

test("the main window has no untranslated Russian literals and every text key exists in all four locales", async () => {
  const mainFiles = [
    "Accounts.jsx", "AccountRefresh.jsx", "LoginMessages.jsx", "PhoneFlag.jsx",
    "PremiumDetails.jsx", "WindowControls.jsx", "ReleaseUpdates.jsx", "LanguageMenu.jsx",
    "ProxySettings.jsx", "DiagnosticsPanel.jsx", "PlaneBackup.jsx", "GroupExport.jsx",
    "ApiSettings.jsx", "DesktopSettings.jsx", "BackupImport.jsx", "AppearanceSettings.jsx",
    "AddAccount.jsx", "TwoFactorSettings.jsx", "local-accounts.js",
    "filters.js", "profiles.js", "telegram.js", "two-factor.js",
  ];
  const keys = new Set();
  for (const file of mainFiles) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /[А-Яа-яЁё]/, `${file} must not contain Russian interface literals`);
    assert.doesNotMatch(source, /\bru-RU\b/, `${file} must not hardcode the Russian locale`);
    for (const match of source.matchAll(/\bt\(\s*["'`]([^"'`]+)["'`]/g)) {
      if (!match[1].includes("${")) keys.add(match[1]);
    }
  }
  assert.ok(keys.size > 40, `expected many translated keys, got ${keys.size}`);
  for (const locale of locales) {
    const present = new Set(flatten(resources[locale].translation));
    for (const key of keys) {
      const found = present.has(key) || [...present].some((candidate) => candidate.startsWith(`${key}_`));
      assert.equal(found, true, `${locale}: missing translation for ${key}`);
    }
  }
});

test("result statuses, proxy results and local batch summaries are translated in all four locales", () => {
  const diagnosticResults = [
    "OK", "ERROR", "PARTIAL", "CANCELLED", "SKIPPED", "TIMEOUT",
    "DENIED", "UNAVAILABLE", "LIMITED", "INVALID", "SAVED", "NOT_FOUND",
  ];
  const proxyResults = [
    "OK", "OK_DIRECT", "PROXY_TIMEOUT", "PROXY_PORT_UNREACHABLE", "PROXY_PORT_ONLY",
    "PROXY_PROTOCOL_ERROR", "PROXY_AUTH_FAILED", "PROXY_ROUTE_REFUSED", "TELEGRAM_UNREACHABLE",
  ];
  for (const locale of locales) {
    const translation = resources[locale].translation;
    for (const code of diagnosticResults) {
      assert.equal(typeof translation.diagnostics.results[code], "string", `${locale}: diagnostics.${code}`);
      assert.ok(translation.diagnostics.results[code].trim(), `${locale}: diagnostics.${code}`);
    }
    for (const code of proxyResults) {
      assert.equal(typeof translation.proxy.results[code], "string", `${locale}: proxy.${code}`);
      assert.ok(translation.proxy.results[code].trim(), `${locale}: proxy.${code}`);
    }
    for (const key of ["done", "skipped", "failed", "cancelled"]) {
      assert.equal(typeof translation.accounts.localBatch[key], "string", `${locale}: accounts.localBatch.${key}`);
      assert.ok(translation.accounts.localBatch[key].trim(), `${locale}: accounts.localBatch.${key}`);
    }
    for (const key of [
      "proxy.title", "proxy.addressPlaceholder", "diagnostics.note", "diagnostics.entriesAria",
      "backup.title", "backup.help", "groupExport.selectedCount", "groupExport.help",
    ]) {
      const value = key.split(".").reduce((value, part) => value?.[part], translation);
      assert.equal(typeof value, "string", `${locale}: ${key}`);
      assert.ok(value.trim(), `${locale}: ${key}`);
    }
    if (locale !== "ru") {
      for (const code of diagnosticResults) {
        assert.doesNotMatch(translation.diagnostics.results[code], /[А-Яа-яЁё]/, `${locale}: diagnostics.${code}`);
      }
      for (const code of proxyResults) {
        assert.doesNotMatch(translation.proxy.results[code], /[А-Яа-яЁё]/, `${locale}: proxy.${code}`);
      }
    }
  }
});

test("sorting and diagnostics time formatting follow the active locale instead of a fixed Russian locale", async () => {
  const accounts = await readFile(new URL("../Accounts.jsx", import.meta.url), "utf8");
  const filters = await readFile(new URL("../filters.js", import.meta.url), "utf8");
  const diagnostics = await readFile(new URL("../DiagnosticsPanel.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(accounts, /Intl\.Collator\(\s*["']ru["']/);
  assert.doesNotMatch(filters, /Intl\.Collator\(\s*["']ru["']/);
  assert.match(accounts, /filterAccounts\([^;]*locale/s);
  assert.match(accounts, /sortedFolders\(folders,\s*locale\)/);
  assert.match(filters, /new Intl\.Collator\(locale/);
  assert.doesNotMatch(diagnostics, /\bru-RU\b/);
  assert.match(diagnostics, /new Intl\.DateTimeFormat\(locale/);
});

/**
 * @param {number} port
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string|number|undefined>, body?: string | Buffer }} [options]
 */
function http(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = body === undefined ? headers : { ...headers, "Content-Length": Buffer.byteLength(body) };
    const req = request({
      hostname: "127.0.0.1", port, path, method, headers: requestHeaders, agent: false,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.setTimeout(3000, () => req.destroy(new Error(`Timed out: ${method} ${path}`)));
    req.once("error", reject);
    req.end(body);
  });
}

test("the selected language survives a restart and changing it never opens Telegram", async (t) => {
  const directory = await temporaryDirectory(t);
  const desktopToken = "synthetic-language-token";
  const headers = { "X-Plane-Desktop": desktopToken };
  let server;

  async function start() {
    server = await startPlane({
      directory, assets: directory, port: 0, desktopToken,
      clientFactory: () => assert.fail("Changing the language must never open a Telegram client"),
    });
    return server.address().port;
  }
  const origin = (port) => `http://127.0.0.1:${port}`;
  const setLanguage = (port, locale) => http(port, "/api/preferences/language", {
    method: "POST",
    headers: { ...headers, Origin: origin(port), "Content-Type": "application/json" },
    body: JSON.stringify({ locale }),
  });
  const configLocale = async (port) => {
    const response = await http(port, "/api/config", { headers });
    assert.equal(response.status, 200);
    return JSON.parse(response.text).locale;
  };

  try {
    let port = await start();
    assert.equal(await configLocale(port), "ru");
    for (const locale of locales) {
      assert.equal((await setLanguage(port, locale)).status, 204, locale);
      assert.equal(await configLocale(port), locale, locale);
    }
    assert.equal((await setLanguage(port, "es")).status, 204);
    await server.shutdown();
    server = null;

    port = await start();
    assert.equal(await configLocale(port), "es");
    assert.equal((await setLanguage(port, "zh-CN")).status, 204);
    assert.equal(await configLocale(port), "zh-CN");
    const invalid = await setLanguage(port, "fr");
    assert.equal(invalid.status, 400);
    assert.equal(JSON.parse(invalid.text).code, "LANGUAGE_UNSUPPORTED");
    assert.equal(await configLocale(port), "zh-CN");
  } finally {
    if (server) await server.shutdown();
  }
});
