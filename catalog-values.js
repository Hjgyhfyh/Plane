/** @typedef {{amount: string, nanos: number}} Stars */

/** @param {Stars} balance */
function starsValue(balance) {
  return BigInt(balance.amount) * 1_000_000_000n + BigInt(balance.nanos);
}

/** @param {{stars?: Stars | null}} first @param {{stars?: Stars | null}} second */
export function compareStars(first, second) {
  if (!first.stars || !second.stars) return Number(Boolean(second.stars)) - Number(Boolean(first.stars));
  const delta = starsValue(second.stars) - starsValue(first.stars);
  return delta > 0n ? 1 : delta < 0n ? -1 : 0;
}

/** @param {Stars | null | undefined} balance @param {string} [locale] */
export function formatStars(balance, locale = "ru") {
  if (!balance) return null;
  const total = starsValue(balance);
  const absolute = total < 0n ? -total : total;
  const whole = absolute / 1_000_000_000n;
  const fraction = String(absolute % 1_000_000_000n).padStart(9, "0").replace(/0+$/, "");
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.1)
    .find((part) => part.type === "decimal")?.value ?? ".";
  const wholeText = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(whole);
  return (total < 0n ? "−" : "") + wholeText + (fraction ? decimal + fraction : "");
}

/** @param {Date} date */
export function daysUntil(date, now = new Date()) {
  /** @param {Date} value */
  const utcDay = (value) => new Date(0).setUTCFullYear(value.getFullYear(), value.getMonth(), value.getDate());
  return (utcDay(date) - utcDay(now)) / 86_400_000;
}
