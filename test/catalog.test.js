import assert from "node:assert/strict";
import { test } from "node:test";
import { compareStars, daysUntil, formatStars } from "../catalog-values.js";
import { isCalendarDate, premiumDetails } from "../premium.js";

test("validates leap days, calendar boundaries and input shape", () => {
  for (const date of ["2024-02-29", "2000-02-29", "2026-12-31"]) assert.equal(isCalendarDate(date), true);
  for (const date of ["1900-02-29", "2026-04-31", "2026-00-01", "2026-01-00", "2026-1-01", null]) {
    assert.equal(isCalendarDate(date), false);
  }
});

test("counts local dates across midnight and daylight saving time", () => {
  const original = process.env.TZ;
  try {
    for (const zone of ["America/New_York", "Asia/Yekaterinburg", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      assert.equal(daysUntil(new Date(2026, 2, 9), new Date(2026, 2, 7, 23, 59)), 2, zone);
      assert.equal(daysUntil(new Date(2026, 2, 9), new Date(2026, 2, 9, 23, 59)), 0, zone);
      assert.equal(daysUntil(new Date(2026, 2, 8), new Date(2026, 2, 9, 0, 1)), -1, zone);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

function promo(text) {
  return {
    statusText: text,
    statusEntities: [{ _: "messageEntityFormattedDate", date: 1_798_934_400, offset: text.indexOf("X"), length: 1 }],
    periodOptions: [{ current: false, months: 1 }, { current: true, months: 3 }],
  };
}

test("distinguishes Premium renewal and expiry in four languages", () => {
  for (const [expiry, renewal] of [
    ["Истекает X", "Продлится X"],
    ["Expires on X", "Renews on X"],
    ["Caduca el X", "Se renueva el X"],
    ["到期日 X", "续订日期 X"],
  ]) {
    const expires = premiumDetails(promo(expiry), true);
    assert.equal(expires.months, 3);
    assert.deepEqual(expires.date, { timestamp: 1_798_934_400_000, kind: "expiry" });
    assert.equal(premiumDetails(promo(renewal), true).date?.kind, "renewal");
  }
});

test("leaves ambiguous Premium dates unknown", () => {
  assert.equal(premiumDetails(promo("Paid X"), true).date, null);
  assert.equal(premiumDetails(promo("Expires or renews on X"), true).date, null);
  const multiple = promo("Expires on X or Y");
  multiple.statusEntities.push({ ...multiple.statusEntities[0], offset: multiple.statusText.indexOf("Y") });
  assert.equal(premiumDetails(multiple, true).date, null);
  assert.equal(premiumDetails(promo("Expires on X"), false).date, null);
});

test("reports an unknown Premium period as absent", () => {
  const missing = promo("Expires on X");
  missing.periodOptions = [{ current: false, months: 1 }];
  assert.equal(premiumDetails(missing, true).months, null);
  const invalid = promo("Expires on X");
  invalid.periodOptions = [{ current: true, months: 0 }];
  assert.equal(premiumDetails(invalid, true).months, null);
  assert.deepEqual(premiumDetails(promo("Expires on X"), false),
    { active: false, months: null, status: null, date: null });
});

test("uses all integer and fractional digits of Stars balances", () => {
  const first = { stars: { amount: "9223372036854775807", nanos: 1 } };
  const second = { stars: { amount: "9223372036854775807", nanos: 2 } };
  assert.equal(compareStars(first, second), 1);
  assert.equal(compareStars(second, first), -1);
  assert.equal(compareStars(first, {}), -1);
  assert.equal(formatStars(first.stars).replace(/\s/gu, ""), "9223372036854775807,000000001");
  assert.equal(formatStars({ amount: "0", nanos: -1 }), "−0,000000001");
});
