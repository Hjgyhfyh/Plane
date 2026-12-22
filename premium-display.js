// Pure view model for the Premium details row. Parsing/storage stay in
// premium.js, migrations.js and backups.js; this module only formats what is
// safe to show in the current locale.
import { daysUntil } from "./catalog-values.js";
import { isCalendarDate } from "./premium.js";

const MAX_TIMESTAMP = 8.64e15;
/** @type {Map<string, Intl.NumberFormat>} */
const periodFormatters = new Map();
/** @type {Map<string, Intl.NumberFormat>} */
const dayFormatters = new Map();

/** @param {unknown} locale */
function localeTag(locale) {
  return typeof locale === "string" && locale ? locale : "ru";
}

/** @param {string} locale */
function periodFormatter(locale) {
  const tag = localeTag(locale);
  let formatter = periodFormatters.get(tag);
  if (!formatter) {
    formatter = new Intl.NumberFormat(tag, { style: "unit", unit: "month", unitDisplay: "short" });
    periodFormatters.set(tag, formatter);
  }
  return formatter;
}

/** @param {string} locale */
function dayFormatter(locale) {
  const tag = localeTag(locale);
  let formatter = dayFormatters.get(tag);
  if (!formatter) {
    formatter = new Intl.NumberFormat(tag, { style: "unit", unit: "day", unitDisplay: "long" });
    dayFormatters.set(tag, formatter);
  }
  return formatter;
}

/** @param {number} year @param {number} monthIndex @param {number} day */
function localCalendarDate(year, monthIndex, day) {
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, monthIndex, day);
  date.setHours(0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== monthIndex || date.getDate() !== day) return null;
  return date;
}

/**
 * Telegram date entities are Unix timestamps for a calendar day (UTC midnight).
 * Convert the UTC calendar day to a local-midnight Date so formatting and the
 * local day counter agree in every timezone.
 * @param {unknown} timestamp
 * @returns {Date | null}
 */
export function premiumDateFromTimestamp(timestamp) {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || Math.abs(timestamp) > MAX_TIMESTAMP) return null;
  const utc = new Date(timestamp);
  if (!Number.isFinite(utc.getTime())) return null;
  const year = utc.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  return localCalendarDate(year, utc.getUTCMonth(), utc.getUTCDate());
}

/**
 * @param {unknown} value
 * @returns {Date | null}
 */
export function manualPremiumDate(value) {
  if (!isCalendarDate(value)) return null;
  const [year, month, day] = /** @type {string} */ (value).split("-").map(Number);
  return localCalendarDate(year, month - 1, day);
}

/**
 * @param {Date | null | undefined} date
 * @param {string} [locale]
 * @returns {string | null}
 */
export function formatPremiumDate(date, locale = "ru") {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(localeTag(locale), { day: "numeric", month: "long", year: "numeric" }).format(date);
  } catch {
    return null;
  }
}

/**
 * @param {unknown} months
 * @param {string} [locale]
 * @returns {string | null}
 */
export function formatPremiumPeriod(months, locale = "ru") {
  if (typeof months !== "number" || !Number.isInteger(months) || months <= 0) return null;
  try {
    return periodFormatter(locale).format(months);
  } catch {
    return null;
  }
}

/**
 * @param {unknown} days
 * @param {string} [locale]
 * @returns {string | null}
 */
export function formatPremiumDays(days, locale = "ru") {
  if (typeof days !== "number" || !Number.isInteger(days) || days <= 0) return null;
  try {
    return dayFormatter(locale).format(days);
  } catch {
    return null;
  }
}

/**
 * @typedef {{
 *   premium?: unknown,
 *   premiumDetails?: { months?: unknown, date?: { timestamp?: unknown, kind?: unknown } | null, status?: unknown } | null,
 *   premiumEndsOn?: unknown,
 *   premiumEndsOnSource?: unknown,
 * }} PremiumUser
 * @typedef {{
 *   kind: "renewal" | "expiry" | "manual" | "unknown",
 *   date: Date | null,
 *   editable: boolean,
 *   manual: string | null,
 *   hasManual: boolean,
 *   source: string | null,
 * }} ResolvedPremiumDate
 */

/**
 * @param {PremiumUser | null | undefined} user
 * @returns {ResolvedPremiumDate}
 */
export function resolvePremiumDate(user) {
  const details = user?.premiumDetails;
  const rawManual = user?.premiumEndsOn;
  const manual = isCalendarDate(rawManual) ? /** @type {string} */ (rawManual) : null;
  const hasManual = typeof rawManual === "string" && rawManual.length > 0;
  const source = typeof user?.premiumEndsOnSource === "string" && user.premiumEndsOnSource
    ? user.premiumEndsOnSource : null;
  const rawKind = details?.date?.kind;
  const telegramDate = premiumDateFromTimestamp(details?.date?.timestamp);
  if (telegramDate && (rawKind === "renewal" || rawKind === "expiry")) {
    return { kind: rawKind, date: telegramDate, editable: false, manual, hasManual, source };
  }
  const manualDate = manualPremiumDate(manual);
  if (manualDate) {
    return { kind: "manual", date: manualDate, editable: true, manual, hasManual, source };
  }
  return { kind: "unknown", date: null, editable: true, manual, hasManual, source };
}

/**
 * @param {PremiumUser | null | undefined} user
 * @param {{ locale?: string, t: (key: string, params?: Record<string, unknown>) => string, now?: Date }} options
 */
export function premiumView(user, { locale = "ru", t, now = new Date() }) {
  const active = Boolean(user?.premium);
  const period = active ? formatPremiumPeriod(user?.premiumDetails?.months, locale) : null;
  const title = period ? t("premium.compact", { period }) : "Premium";
  const resolved = resolvePremiumDate(user);
  let dateKind = active ? "unknown" : null;
  let dateLabel = null;
  let dateText = null;
  let days = null;
  let daysText = null;
  if (active) {
    const date = resolved.date;
    const formatted = date ? formatPremiumDate(date, locale) : null;
    if (date && formatted) {
      dateKind = resolved.kind;
      dateText = formatted;
      dateLabel = t(`premium.${resolved.kind}`);
      days = daysUntil(date, now);
      daysText = days > 0 ? formatPremiumDays(days, locale) : t(days === 0 ? "premium.today" : "premium.passed");
    } else {
      dateLabel = t("premium.unknownDate");
    }
  }
  return {
    active,
    period,
    title,
    dateKind,
    dateLabel,
    dateText,
    days,
    daysText,
    hasDate: Boolean(dateText),
    editable: resolved.editable,
    manual: resolved.manual,
    hasManual: resolved.hasManual,
    source: resolved.source,
  };
}
