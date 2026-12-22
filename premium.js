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
    const renewal = /\b(?:renews?|renewal|next (?:payment|billing)|se renueva|renovaci[oó]n)\b|продл|следующ.{0,12}плат[её]ж|续订|下次扣款/iu.test(context);
    const expiry = /\b(?:ends?|expires?|until|caduca|vence|expira|vencimiento)\b|действует до|истекает|заканчивается|до окончания|到期|截止/iu.test(context);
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
