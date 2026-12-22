import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { languages, validLanguage } from "./language.js";
import { loginEventTemplates } from "./login-event-text.js";
import { releaseText } from "./release-text.js";
import { uiText } from "./ui-text.js";

/** @typedef {"ru" | "en" | "es" | "zh-CN"} PlaneLocale */
/** @typedef {{ label: string, saveError: string }} LanguageText */
/** @typedef {{ translation: Record<string, any> }} LocaleResource */

export const supportedLocales = languages.map(({ locale }) => locale);

/** @returns {Record<PlaneLocale, LocaleResource>} */
export function buildResources() {
  /** @type {Record<PlaneLocale, LocaleResource>} */
  const resources = {
    ru: { translation: {} }, en: { translation: {} }, es: { translation: {} }, "zh-CN": { translation: {} },
  };
  for (const { locale, label, saveError } of languages) {
    const key = /** @type {PlaneLocale} */ (locale);
    /** @type {LanguageText} */
    const language = { label, saveError };
    resources[key] = {
      translation: {
        ...uiText[key],
        language,
        login: loginEventTemplates[key],
        release: releaseText[key],
      },
    };
  }
  return resources;
}

export const resources = buildResources();

/**
 * @param {unknown} value
 * @returns {PlaneLocale}
 */
export const normalizeLocale = (value) => (validLanguage(value) ? /** @type {PlaneLocale} */ (value) : "ru");

/**
 * Map a browser or OS language tag to one of the four supported locales.
 * @param {unknown} tag
 * @returns {PlaneLocale}
 */
export function localeFromLanguage(tag) {
  const language = typeof tag === "string" ? tag.toLowerCase() : "";
  if (language.startsWith("zh")) return "zh-CN";
  if (language.startsWith("ru")) return "ru";
  if (language.startsWith("es")) return "es";
  if (language.startsWith("en")) return "en";
  return "ru";
}

if (!i18next.isInitialized) {
  i18next.use(initReactI18next).init({
    resources,
    lng: "ru",
    fallbackLng: "ru",
    supportedLngs: supportedLocales,
    interpolation: { escapeValue: false },
    returnNull: false,
    initAsync: false,
  });
}

export { i18next };

export function currentLocale() {
  return normalizeLocale(i18next.resolvedLanguage || i18next.language);
}

/**
 * Update the shared i18next instance and the document language.
 * @param {unknown} value
 */
export async function applyLocale(value) {
  const locale = normalizeLocale(value);
  if (typeof document !== "undefined" && document.documentElement.lang !== locale) {
    document.documentElement.lang = locale;
  }
  if (i18next.resolvedLanguage !== locale && i18next.language !== locale) {
    await i18next.changeLanguage(locale);
  }
  return locale;
}

/** @param {any} t @param {string} key */
export function hasTextKey(t, key) {
  if (typeof t?.exists === "function" && t.exists(key)) return true;
  return i18next.exists(key);
}

/**
 * Translate a server error code or a legacy error object.
 * @param {any} failure
 * @param {any} t
 */
export function failureMessage(failure, t) {
  if (!failure) return "";
  if (failure instanceof TypeError || failure.name === "TypeError") return t("errors.PLANE_UNREACHABLE");
  if (typeof failure.code === "string" && failure.code && hasTextKey(t, `errors.${failure.code}`)) {
    return t(`errors.${failure.code}`, failure.params || {});
  }
  if (typeof failure.message === "string" && failure.message) return failure.message;
  return t("errors.UNKNOWN_ERROR");
}

/**
 * Translate a server error/issue code; unknown legacy text is shown as is.
 * @param {any} code @param {any} t @param {Record<string, unknown>} [params] @param {string} [fallback]
 */
export function codeMessage(code, t, params = {}, fallback = "") {
  if (!code) return fallback;
  if (hasTextKey(t, `errors.${code}`)) return t(`errors.${code}`, params);
  return fallback || code;
}

/** @param {any} error @param {any} t */
export function errorMessage(error, t) {
  return failureMessage(error, t);
}

/**
 * Detail suffix for a refresh result row. A successful result has no error
 * detail; legacy "OK" tokens from older jobs are not shown either.
 * @param {any} code @param {any} reason @param {any} t
 */
export function refreshResultDetail(code, reason, t) {
  const resultCode = code === "OK" ? undefined : code;
  const resultReason = reason === "OK" ? undefined : reason;
  if (resultCode && hasTextKey(t, `refresh.skipped.${resultCode}`)) return t(`refresh.skipped.${resultCode}`);
  for (const value of [resultCode, resultReason]) {
    if (value && hasTextKey(t, `errors.${value}`)) return t(`errors.${value}`);
  }
  return resultReason && resultReason !== resultCode ? resultReason : resultCode || "";
}
