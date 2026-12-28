import assert from "node:assert/strict";
import { test } from "node:test";
import { i18next, applyLocale, buildResources, failureMessage, localeFromLanguage, normalizeLocale, refreshResultDetail, resources } from "../i18n.js";
import { languages } from "../language.js";
import { loginEventText, loginEventTemplates } from "../login-event-text.js";
import { listSavedFilters, post, saveSavedFilters } from "../profiles.js";
import { releaseText } from "../release-text.js";
import { uiText } from "../ui-text.js";

function flatten(value, prefix = "") {
  return Object.entries(value).flatMap(([key, item]) =>
    item && typeof item === "object"
      ? flatten(item, `${prefix}${key}.`)
      : [[`${prefix}${key}`, item]]);
}

function keysOf(value, locale) {
  return flatten(value[locale]).map(([key]) => key).sort();
}

test("the four locale dictionaries have identical non-empty keys", () => {
  const locales = ["ru", "en", "es", "zh-CN"];
  assert.deepEqual(Object.keys(uiText).sort(), locales.slice().sort());
  assert.deepEqual(Object.keys(resources).sort(), locales.slice().sort());
  assert.deepEqual(languages.map(({ locale }) => locale), ["ru", "en", "es", "zh-CN"]);
  const expected = flatten(uiText.ru).map(([key]) => key).sort();
  for (const locale of locales) {
    assert.deepEqual(keysOf(uiText, locale), expected, locale);
    const values = flatten(uiText[locale]);
    assert.equal(values.filter(([, value]) => typeof value !== "string" || !value.trim()).length, 0, locale);
    const expectedResource = expected.concat(flatten({
      language: { label: "", saveError: "" },
      login: loginEventTemplates[locale],
      release: releaseText[locale],
    }).map(([key]) => key)).sort();
    assert.deepEqual(flatten(resources[locale].translation).map(([key]) => key).sort(), expectedResource, locale);
  }
});

test("i18next exposes the existing dictionaries and plural forms for every locale", async () => {
  assert.deepEqual(Object.keys(buildResources()).sort(), ["en", "es", "ru", "zh-CN"]);
  assert.equal(i18next.t("release.title", { lng: "en" }), "Plane updates");
  assert.equal(i18next.t("release.title", { lng: "es" }), "Actualizaciones de Plane");
  assert.equal(i18next.t("release.title", { lng: "zh-CN" }), "Plane 更新");
  assert.equal(i18next.t("language.label", { lng: "ru" }), "Язык обновлений и событий входа");
  assert.equal(i18next.t("login.pausedUntil", { lng: "en", date: "10:00" }), "Telegram has paused requests until 10:00.");
  assert.equal(i18next.t("login.received", { lng: "ru", age: "42 сек. назад" }), "Получено 42 сек. назад");
  assert.equal(loginEventText.ru.received("42 сек."), "Получено 42 сек.");
  assert.equal(i18next.t("import.filesSelected", { lng: "ru", count: 1 }), "Выбран 1 файл");
  assert.equal(i18next.t("import.filesSelected", { lng: "ru", count: 2 }), "Выбрано 2 файла");
  assert.equal(i18next.t("import.filesSelected", { lng: "ru", count: 5 }), "Выбрано 5 файлов");
  assert.equal(i18next.t("import.filesSelected", { lng: "en", count: 2 }), "2 files selected");
  assert.equal(i18next.t("import.filesSelected", { lng: "es", count: 1 }), "1 archivo seleccionado");
  assert.equal(i18next.t("import.filesSelected", { lng: "zh-CN", count: 3 }), "已选择 3 个文件");
  assert.equal(normalizeLocale("fr"), "ru");
  assert.equal(normalizeLocale("en"), "en");
  assert.equal(localeFromLanguage("zh-TW"), "zh-CN");
  assert.equal(localeFromLanguage("ru-RU"), "ru");
  assert.equal(localeFromLanguage("es-419"), "es");
  assert.equal(localeFromLanguage("en-US"), "en");
  assert.equal(localeFromLanguage("fr-FR"), "ru");
  assert.equal(await applyLocale("zh-CN"), "zh-CN");
  assert.equal(i18next.t("release.check"), "检查更新");
  assert.equal(await applyLocale("ru"), "ru");
});

test("the shared error table translates server codes in all four locales", () => {
  const failure = Object.assign(new Error("FLOOD_WAIT_SECONDS"), {
    code: "FLOOD_WAIT_SECONDS", params: { seconds: 7 },
  });
  const expected = {
    ru: "Telegram ограничил запросы на 7 с.",
    en: "Telegram has limited requests for 7 s.",
    es: "Telegram ha limitado las solicitudes durante 7 s.",
    "zh-CN": "Telegram 已限制请求 7 秒。",
  };
  for (const [locale, text] of Object.entries(expected)) {
    assert.equal(failureMessage(failure, i18next.getFixedT(locale)), text, locale);
    assert.equal(uiText[locale].errors.FLOOD_WAIT_SECONDS.replace("{{seconds}}", "7"), text, locale);
  }
  assert.equal(failureMessage(new TypeError("Failed to fetch"), i18next.getFixedT("en")), "Could not connect to Plane.");
  assert.equal(failureMessage(Object.assign(new Error("Synthetic password error"), {}), i18next.getFixedT("en")),
    "Synthetic password error");
  assert.equal(failureMessage(failure, i18next.getFixedT("en")).includes("{{"), false);
  const premium = Object.assign(new Error("FLOOD_PREMIUM_WAIT"), { code: "FLOOD_PREMIUM_WAIT" });
  const premiumText = {
    ru: "Telegram ограничил запросы Premium. Дождитесь окончания паузы.",
    en: "Telegram has limited Premium requests. Wait for the pause to end.",
    es: "Telegram ha limitado las solicitudes Premium. Espera a que termine la pausa.",
    "zh-CN": "Telegram 已限制 Premium 请求，请等待暂停结束。",
  };
  for (const [locale, expected] of Object.entries(premiumText)) {
    assert.equal(failureMessage(premium, i18next.getFixedT(locale)), expected, locale);
    assert.equal(refreshResultDetail("FLOOD_PREMIUM_WAIT", "FLOOD_PREMIUM_WAIT", i18next.getFixedT(locale)), expected, locale);
  }
});

test("folder and note validation codes translate with params for every locale", () => {
  const locales = ["ru", "en", "es", "zh-CN"];
  /** @type {[string, Record<string, unknown>][]} */
  const cases = [
    ["FOLDER_NAME_REQUIRED", {}],
    ["FOLDER_NAME_INVALID", {}],
    ["FOLDER_NAME_TOO_LONG", { max: 60 }],
    ["FOLDER_NAME_DUPLICATE", {}],
    ["FOLDER_NOT_FOUND", {}],
    ["NOTES_INVALID", {}],
    ["NOTES_INVALID_CHARACTERS", {}],
    ["NOTES_TOO_LONG", { max: 4000 }],
    ["ACCOUNT_NOT_FOUND", {}],
    ["ACCOUNT_FOLDER_INVALID", {}],
  ];
  for (const locale of locales) {
    const t = i18next.getFixedT(locale);
    for (const [code, params] of cases) {
      const failure = Object.assign(new Error(code), { status: 400, code, params });
      const message = failureMessage(failure, t);
      assert.equal(message, t(`errors.${code}`, params), `${locale}:${code}`);
      assert.equal(message.includes("{{"), false, `${locale}:${code}`);
      if (locale !== "ru") assert.doesNotMatch(message, /[А-Яа-яЁё]/, `${locale}:${code}`);
    }
  }
  assert.notEqual(
    failureMessage(Object.assign(new Error("FOLDER_NAME_TOO_LONG"), { code: "FOLDER_NAME_TOO_LONG", params: { max: 60 } }),
      i18next.getFixedT("en")),
    failureMessage(Object.assign(new Error("FOLDER_NAME_TOO_LONG"), { code: "FOLDER_NAME_TOO_LONG", params: { max: 60 } }),
      i18next.getFixedT("ru")),
  );
});

test("successful refresh rows hide OK and non-JSON API errors translate UNKNOWN_ERROR", async () => {
  for (const locale of ["ru", "en", "es", "zh-CN"]) {
    const t = i18next.getFixedT(locale);
    assert.equal(refreshResultDetail("OK", undefined, t), "", locale);
    assert.equal(refreshResultDetail(undefined, undefined, t), "", locale);
    assert.equal(refreshResultDetail("OK", "OK", t), "", locale);
    assert.equal(refreshResultDetail("SESSION_CHANGED", undefined, t), t("refresh.skipped.SESSION_CHANGED"), locale);
    assert.equal(refreshResultDetail("FLOOD_WAIT", undefined, t), t("errors.FLOOD_WAIT"), locale);
  }
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html>Bad Gateway</html>", {
    status: 502, headers: { "Content-Type": "text/html" },
  });
  try {
    let caught;
    try {
      await post("accounts", {});
    } catch (error) {
      caught = error;
    }
    assert.equal(caught?.status, 502);
    assert.equal(caught?.code, "UNKNOWN_ERROR");
    assert.equal(failureMessage(caught, i18next.getFixedT("ru")), "Произошла ошибка.");
    assert.equal(failureMessage(caught, i18next.getFixedT("en")), "Something went wrong.");
    assert.equal(failureMessage(caught, i18next.getFixedT("es")), "Se produjo un error.");
    assert.equal(failureMessage(caught, i18next.getFixedT("zh-CN")), "发生错误。");
  } finally {
    globalThis.fetch = original;
  }
  const failed = Object.assign(new Error("UNKNOWN_ERROR"), { code: "UNKNOWN_ERROR" });
  assert.equal(failureMessage(failed, i18next.getFixedT("en")), "Something went wrong.");
});

test("coded filter validation and client errors translate for every locale", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("<html>Bad Gateway</html>", {
      status: 503, headers: { "Content-Type": "text/html" },
    });
    /** @type {[() => Promise<unknown>, string][]} */
    const calls = [
      [() => listSavedFilters(), "FILTERS_LOAD_FAILED"],
      [() => saveSavedFilters([]), "FILTERS_SAVE_FAILED"],
    ];
    for (const [call, code] of calls) {
      let caught;
      try {
        await call();
      } catch (error) {
        caught = error;
      }
      assert.equal(caught?.code, code);
      for (const locale of ["ru", "en", "es", "zh-CN"]) {
        const message = failureMessage(caught, i18next.getFixedT(locale));
        assert.equal(message, i18next.t(`errors.${code}`, { lng: locale }), locale);
        if (locale !== "ru") assert.doesNotMatch(message, /[А-Яа-яЁё]/);
      }
    }
    globalThis.fetch = async () => new Response(JSON.stringify({
      error: "FILTER_NAME_DUPLICATE", code: "FILTER_NAME_DUPLICATE", params: {},
    }), { status: 400, headers: { "Content-Type": "application/json" } });
    let coded;
    try {
      await saveSavedFilters([]);
    } catch (error) {
      coded = error;
    }
    assert.equal(coded?.code, "FILTER_NAME_DUPLICATE");
    assert.equal(failureMessage(coded, i18next.getFixedT("en")), "This filter name is already in use.");
    const validation = Object.assign(new TypeError("TAG_TOO_LONG"), { code: "TAG_TOO_LONG", params: { max: 32 } });
    assert.equal(failureMessage(validation, i18next.getFixedT("en")), "Tag is longer than 32 characters.");
    assert.equal(failureMessage(validation, i18next.getFixedT("es")), "La etiqueta supera los 32 caracteres.");
    assert.equal(failureMessage(validation, i18next.getFixedT("zh-CN")), "标签超过 32 个字符。");
    assert.equal(failureMessage(new TypeError("Failed to fetch"), i18next.getFixedT("en")), "Could not connect to Plane.");
  } finally {
    globalThis.fetch = original;
  }
});

test("every required server, import and vault code has a translation and the lock bundle stays complete", () => {
  const codes = [
    "LOCAL_ORIGIN_REQUIRED", "STORAGE_CLOSING", "LANGUAGE_UNSUPPORTED", "ACCOUNT_NOT_FOUND", "HISTORY_DESKTOP_ONLY",
    "HISTORY_STATE_REQUIRED", "PAUSE_CONFIRM_REQUIRED", "TELEGRAM_BUSY", "API_CREDENTIALS_FORMAT",
    "API_CREDENTIALS_INVALID", "CREDENTIALS_MISSING", "SESSION_NOT_INACTIVE", "BACKUP_FORMAT_NOT_FOUND",
    "LOCAL_SESSION_NOT_FOUND", "PREMIUM_DATE_REQUIRED", "REVEAL_DESKTOP_ONLY", "LOGIN_EVENT_REQUIRED",
    "LOGIN_EVENT_UNAVAILABLE", "IMPORT_BUSY", "IMPORT_LIMIT", "IMPORT_EMPTY", "IMPORT_FILES_INVALID",
    "IMPORT_TOO_LARGE", "IMPORT_SOURCE_LIMIT", "REQUEST_INVALID", "PASSCODE_INVALID", "TDATA_PASSCODE_INVALID",
    "PHONE_FORMAT", "PHONE_FLOW_EXISTS", "PHONE_BANNED", "PHONE_INVALID", "LOGIN_SETUP_IN_APP", "CONFIRM_IN_APP",
    "PHONE_VERIFY_BUSY", "CODE_INPUT_REQUIRED", "PASSWORD_INPUT_REQUIRED", "CODE_INVALID", "PASSWORD_INVALID",
    "PASSWORD_TOO_LONG", "TWO_FACTOR_ACTION_INVALID", "TWO_FACTOR_PASSWORD_REQUIRED", "TWO_FACTOR_PASSWORD_SHORT",
    "TWO_FACTOR_PASSWORD_LONG", "TWO_FACTOR_HINT_INVALID", "TWO_FACTOR_HINT_LONG", "TWO_FACTOR_ALREADY_ENABLED",
    "TWO_FACTOR_NOT_ENABLED", "TWO_FACTOR_RETRY",
    "CODE_EXPIRED", "TOO_MANY_ATTEMPTS", "PASSWORD_REQUIRED", "SESSION_KEY_MISSING", "TELEGRAM_TIMEOUT",
    "TELEGRAM_UNREACHABLE", "TELEGRAM_FAILED", "FLOOD_WAIT", "FLOOD_PREMIUM_WAIT", "FLOOD_WAIT_SECONDS", "FLOOD_WAIT_UNKNOWN",
    "NETWORK_UNAVAILABLE", "CANCELLED", "SESSION_CHANGED", "SESSION_REVOKED", "SESSION_EXPIRED",
    "AUTH_KEY_UNREGISTERED", "AUTH_KEY_INVALID", "AUTH_KEY_DUPLICATED", "USER_DEACTIVATED",
    "USER_DEACTIVATED_BAN", "SESSION_BUSY", "PROFILE_MISMATCH", "QUEUE_FULL", "GROUP_UNAVAILABLE", "CHECK_FAILED",
    "CHECK_INTERRUPTED", "BOT_SESSION", "STARS_UNAVAILABLE", "PHOTO_UNAVAILABLE", "REFRESH_NOT_FOUND",
    "REFRESH_INVALID", "REFRESH_BUSY", "SESSION_FORMAT", "SESSION_PRIMARY_REQUIRED", "TDATA_KEY_MISSING",
    "TDATA_PASSWORD_INVALID", "TDATA_UNREADABLE", "TDATA_ACCOUNTS_INVALID", "TDATA_SESSION_MISSING",
    "ZIP_TOO_MANY_FILES", "ZIP_ENCRYPTED", "ZIP_ENTRY_TOO_LARGE", "ZIP_ENTRY_UNREADABLE", "BACKUP_TOO_LARGE",
    "ZIP_NO_BACKUPS", "ZIP_UNREADABLE", "ZIP_TOO_DEEP", "PLANE_UNREACHABLE", "UNKNOWN_ERROR", "COPY_UNAVAILABLE",
    "DROP_NO_FILES", "VAULT_HEADER_DAMAGED", "VAULT_VERSION_INCOMPATIBLE", "VAULT_WRONG_PASSWORD",
    "VAULT_PASSWORD_LENGTH", "VAULT_PROTECTOR_UNAVAILABLE", "VAULT_KEY_UNAVAILABLE", "VAULT_KEY_MISSING",
    "VAULT_PASSWORD_SHORT", "VAULT_RECOVERY_MISSING", "VAULT_UNLOCK_BUSY", "VAULT_OPEN_FAILED",
    "VAULT_SERVICE_UNAVAILABLE", "VAULT_SERVICE_TIMEOUT", "VAULT_SERVICE_STOPPED", "VAULT_SERVICE_START_FAILED",
    "VAULT_KEY_NOT_RECEIVED", "SQLITE_NOTADB", "SQLITE_CORRUPT", "SQLITE_BUSY", "SQLITE_FULL", "ENOSPC", "EBUSY", "EPERM",
    "FAVORITE_STATE_INVALID", "LOCAL_CHANGES_REQUIRED", "TAGS_INVALID", "TAGS_LIST_REQUIRED", "TAGS_LIMIT",
    "TAG_INVALID", "TAG_TOO_LONG", "TAG_CHARACTERS_INVALID", "FILTERS_INVALID", "FILTERS_LIST_INVALID",
    "FILTERS_LIMIT", "FILTER_INVALID", "FILTER_ID_INVALID", "FILTER_NAME_INVALID", "FILTER_NAME_DUPLICATE",
    "FILTER_QUERY_INVALID", "FILTER_PREMIUM_INVALID", "FILTER_CONDITIONS_INVALID", "FILTERS_LOAD_FAILED",
    "FILTERS_SAVE_FAILED", "FOLDER_NAME_REQUIRED", "FOLDER_NAME_INVALID", "FOLDER_NAME_TOO_LONG",
    "FOLDER_NAME_DUPLICATE", "FOLDER_NOT_FOUND", "NOTES_INVALID", "NOTES_INVALID_CHARACTERS", "NOTES_TOO_LONG",
    "ACCOUNT_FOLDER_INVALID",
  ];
  const lockKeys = flatten(uiText.ru.lock).map(([key]) => key).sort();
  for (const locale of ["ru", "en", "es", "zh-CN"]) {
    for (const code of codes) assert.equal(typeof uiText[locale].errors[code], "string", `${locale}:${code}`);
    assert.deepEqual(flatten(uiText[locale].lock).map(([key]) => key).sort(), lockKeys, locale);
    for (const [key] of flatten(uiText[locale].lock)) assert.ok(uiText[locale].lock[key], `${locale}:lock.${key}`);
  }
});
