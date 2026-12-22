export function premiumDetails(promo, active) {
  if (!active) return { active: false, months: null, status: null, date: null };
  const plan = promo.periodOptions.find((option) => option.current);
  const months = Number.isInteger(plan?.months) && plan.months > 0 ? plan.months : null;
  const status = promo.statusText.trim().slice(0, 800) || null;
  const dates = promo.statusEntities.filter((entity) =>
    entity._ === "messageEntityFormattedDate" && Number.isInteger(entity.date) && entity.date > 0);
  let date = null;
  if (status && dates.length === 1) {
    const entity = dates[0];
    const context = status.slice(Math.max(0, entity.offset - 64), entity.offset + entity.length + 36);
    if (/\b(?:renews?|renewal|next (?:payment|billing))\b|продл|продлен|следующ.{0,12}плат[её]ж/iu.test(context)) {
      date = { timestamp: entity.date * 1000, kind: "renewal" };
    } else if (/\b(?:ends?|expires?|until)\b|действует до|истекает|заканчивается|до окончания/iu.test(context)) {
      date = { timestamp: entity.date * 1000, kind: "expiry" };
    }
  }
  return { active: true, months, status, date };
}

export function isCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
