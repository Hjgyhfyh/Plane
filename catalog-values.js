/** @typedef {{amount: string, nanos: number}} Stars */

/**
 * @param {unknown} balance
 * @returns {bigint | null}
 */
export function starsTotal(balance) {
  if (!balance || typeof balance !== "object") return null;
  const { amount, nanos } = /** @type {{amount?: unknown, nanos?: unknown}} */ (balance);
  if (typeof amount !== "string" || !/^-?\d+$/.test(amount)) return null;
  if (typeof nanos !== "number" || !Number.isInteger(nanos)) return null;
  try {
    return BigInt(amount) * 1_000_000_000n + BigInt(nanos);
  } catch {
    return null;
  }
}

/** @param {{stars?: Stars | null}} first @param {{stars?: Stars | null}} second */
export function compareStars(first, second) {
  const left = starsTotal(first?.stars);
  const right = starsTotal(second?.stars);
  if (left === null) return right === null ? 0 : 1;
  if (right === null) return -1;
  return left > right ? -1 : left < right ? 1 : 0;
}

/** @param {Stars | null | undefined} balance */
export function formatStars(balance) {
  const total = starsTotal(balance);
  if (total === null) return "Недоступно";
  const absolute = total < 0n ? -total : total;
  const whole = (absolute / 1_000_000_000n).toLocaleString("ru-RU");
  const fraction = String(absolute % 1_000_000_000n).padStart(9, "0").replace(/0+$/, "");
  return (total < 0n ? "−" : "") + whole + (fraction ? "," + fraction : "");
}

/** @param {Date} date */
export function daysUntil(date, now = new Date()) {
  /** @param {Date} value */
  const utcDay = (value) => new Date(0).setUTCFullYear(value.getFullYear(), value.getMonth(), value.getDate());
  return (utcDay(date) - utcDay(now)) / 86_400_000;
}
