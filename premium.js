const renewalPattern = /\b(?:renews?|renewal|next (?:payment|billing)|se renueva|renovaci[oó]n)\b|продл|следующ.{0,12}плат[её]ж|续订|下次扣款/giu;
const expiryPattern = /\b(?:ends?|expires?|until|caduca|vence|expira|vencimiento)\b|действует до|истекает|заканчивается|до окончания|到期|截止/giu;

/** @param {string} text @param {number} index @param {number} [length] */
function clauseBefore(text, index, length = 28) {
  const start = Math.max(0, index - length);
  const before = text.slice(start, index);
  const boundary = Math.max(...[".", "!", "?", ";", ":", ",", "，", "。", "！", "？", "；", "：", "\n"]
    .map((mark) => before.lastIndexOf(mark)));
  return before.slice(boundary + 1);
}

/** @param {string} text @param {number} index */
function negated(text, index) {
  const before = clauseBefore(text, index);
  return /(?:\b(?:not|never|no|without|cannot|can't|won't|doesn't|don't|isn't|aren't|wasn't|weren't)\b|n['’]t\b)/iu.test(before) ||
    /(?<![\p{L}])(?:не|нет|без|никогда)(?![\p{L}])/iu.test(before) ||
    /(?:\bno\b|\bnunca\b|\bsin\b)/iu.test(before) ||
    /(?:不会|不再|不可|不能|不|未|没|无)/u.test(before);
}

/** @param {RegExp} pattern @param {string} text */
function unnegatedMatch(pattern, text) {
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (!negated(text, match.index)) return true;
  }
  return false;
}

/**
 * @typedef {{
 *   periodOptions: { current?: boolean, months: number }[],
 *   statusText: string,
 *   statusEntities: { _: string, offset: number, length: number, date?: number }[],
 * }} PremiumPromo
 */

/**
 * @param {PremiumPromo} promo
 * @param {boolean} active
 * @returns {import("./types/contracts.js").PremiumDetails}
 */
export function premiumDetails(promo, active) {
  if (!active) return { active: false, months: null, status: null, date: null };
  const plan = promo.periodOptions.find((option) => option.current);
  const months = plan && Number.isInteger(plan.months) && plan.months > 0 ? plan.months : null;
  const status = promo.statusText.trim().slice(0, 800) || null;
  const dates = promo.statusEntities.filter((entity) =>
    entity._ === "messageEntityFormattedDate" && typeof entity.date === "number" &&
    Number.isInteger(entity.date) && entity.date > 0);
  /** @type {import("./types/contracts.js").PremiumDate | null} */
  let date = null;
  if (status && dates.length === 1) {
    const entity = dates[0];
    const context = promo.statusText.slice(Math.max(0, entity.offset - 64), entity.offset + entity.length + 36);
    const renewal = unnegatedMatch(renewalPattern, context);
    const expiry = unnegatedMatch(expiryPattern, context);
    if (renewal !== expiry && entity.date !== undefined) {
      date = { timestamp: entity.date * 1000, kind: renewal ? "renewal" : "expiry" };
    }
  }
  return { active: true, months, status, date };
}

/** @param {unknown} value */
export function isCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Returns the local date for a validated manual Premium date, or null for invalid values.
 * @param {unknown} value
 * @returns {Date | null}
 */
export function manualPremiumDate(value) {
  if (!isCalendarDate(value)) return null;
  return new Date(value + "T00:00:00");
}

/**
 * Returns a valid Date for a Telegram Premium entity timestamp, or null for damaged data.
 * @param {{date?: {timestamp?: unknown} | null} | null | undefined} details
 * @returns {Date | null}
 */
export function premiumDetailsDate(details) {
  const timestamp = details?.date?.timestamp;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date : null;
}

const premiumDateLabel = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });

/**
 * Formats a valid Premium date without throwing RangeError on damaged values.
 * @param {Date | null | undefined} date
 * @returns {string | null}
 */
export function formatPremiumDate(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
  try {
    return premiumDateLabel.format(date);
  } catch {
    return null;
  }
}

/**
 * Resolves the Premium date shown and edited in PremiumDetails without trusting stored strings.
 * @param {{premium?: unknown, premiumDetails?: {date?: {timestamp?: unknown, kind?: unknown} | null} | null, premiumEndsOn?: unknown} | null | undefined} user
 */
export function premiumDateView(user) {
  const details = user?.premiumDetails;
  const knownDate = premiumDetailsDate(details);
  const rawManual = user?.premiumEndsOn;
  const manual = typeof rawManual === "string" && isCalendarDate(rawManual) ? rawManual : null;
  return {
    knownDate,
    manual,
    hasManual: typeof rawManual === "string" && rawManual.length > 0,
    date: knownDate ?? manualPremiumDate(manual),
    prefix: knownDate ? details?.date?.kind === "renewal" ? "Продление" : "Окончание" : "Указано вручную",
  };
}
