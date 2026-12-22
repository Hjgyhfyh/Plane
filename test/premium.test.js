import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { i18next } from "../i18n.js";
import { premiumView, resolvePremiumDate } from "../premium-display.js";

const locales = ["ru", "en", "es", "zh-CN"];

function viewFor(user, locale = "ru", now) {
  return premiumView(user, { locale, t: i18next.getFixedT(locale), now });
}

test("shows a compact localized Premium period and omits it when missing", () => {
  const expected = {
    ru: "Premium · 3 мес.",
    en: "Premium · 3 mths",
    es: "Premium · 3 m.",
    "zh-CN": "Premium · 3个月",
  };
  for (const locale of locales) {
    const view = viewFor({
      premium: true,
      premiumDetails: { active: true, months: 3, status: null, date: null },
    }, locale);
    assert.equal(view.title, expected[locale], locale);
    assert.equal(view.period, expected[locale].slice("Premium · ".length), locale);
  }
  for (const months of [null, undefined, 0, -3, 1.5, "3", Number.NaN]) {
    const view = viewFor({ premium: true, premiumDetails: { active: true, months, date: null } });
    assert.equal(view.title, "Premium", String(months));
    assert.equal(view.period, null, String(months));
  }
  assert.equal(viewFor({ premium: false, premiumDetails: { months: 3 } }).title, "Premium");
  assert.equal(viewFor({ premium: true }).title, "Premium");
  assert.equal(viewFor({ premium: false }).title, "Premium");
});

test("distinguishes renewal, expiry, manual and unknown Premium dates", () => {
  const timestamp = 1_798_934_400_000;
  const labels = {
    ru: { renewal: "Продление", expiry: "Окончание", manual: "Указано вручную", unknown: "Дата неизвестна", date: "3 января 2027 г." },
    en: { renewal: "Renewal", expiry: "Expiry", manual: "Set manually", unknown: "Date unknown", date: "January 3, 2027" },
    es: { renewal: "Renovación", expiry: "Finalización", manual: "Indicada manualmente", unknown: "Fecha desconocida", date: "3 de enero de 2027" },
    "zh-CN": { renewal: "续订", expiry: "到期", manual: "手动指定", unknown: "日期未知", date: "2027年1月3日" },
  };
  for (const locale of locales) {
    const renewal = viewFor({
      premium: true,
      premiumDetails: { months: 3, date: { timestamp, kind: "renewal" } },
    }, locale, new Date(2027, 0, 3, 12));
    assert.equal(renewal.dateKind, "renewal", locale);
    assert.equal(renewal.dateLabel, labels[locale].renewal, locale);
    assert.equal(renewal.dateText, labels[locale].date, locale);
    assert.equal(renewal.editable, false, locale);

    const expiry = viewFor({
      premium: true,
      premiumDetails: { months: 3, date: { timestamp, kind: "expiry" } },
    }, locale, new Date(2027, 0, 3, 12));
    assert.equal(expiry.dateKind, "expiry", locale);
    assert.equal(expiry.dateLabel, labels[locale].expiry, locale);
    assert.equal(expiry.dateText, labels[locale].date, locale);

    const manual = viewFor({
      premium: true,
      premiumDetails: { months: 1, date: null, status: "Paid X" },
      premiumEndsOn: "2027-01-31",
      premiumEndsOnSource: "manual",
    }, locale, new Date(2027, 0, 31, 12));
    assert.equal(manual.dateKind, "manual", locale);
    assert.equal(manual.dateLabel, labels[locale].manual, locale);
    assert.equal(manual.dateText, locale === "ru" ? "31 января 2027 г."
      : locale === "en" ? "January 31, 2027"
        : locale === "es" ? "31 de enero de 2027" : "2027年1月31日", locale);
    assert.equal(manual.editable, true, locale);

    const unknown = viewFor({
      premium: true,
      premiumDetails: { months: 3, date: null, status: "Paid X" },
      premiumEndsOn: null,
    }, locale);
    assert.equal(unknown.dateKind, "unknown", locale);
    assert.equal(unknown.dateLabel, labels[locale].unknown, locale);
    assert.equal(unknown.dateText, null, locale);
    assert.equal(unknown.daysText, null, locale);
    assert.equal(unknown.hasDate, false, locale);
  }
});

test("treats damaged stored dates and ambiguous kinds as unknown without throwing", () => {
  const timestamp = 1_798_934_400_000;
  for (const raw of ["bad-date", "2026-02-31", "2026-04-31", "2026-1-01", ""]) {
    const view = viewFor({
      premium: true,
      premiumEndsOn: raw,
      premiumEndsOnSource: raw ? "manual" : null,
      premiumDetails: { months: 3, date: null, status: "Paid X" },
    });
    assert.equal(view.dateKind, "unknown", raw);
    assert.equal(view.dateLabel, "Дата неизвестна", raw);
    assert.equal(view.manual, null, raw);
    assert.equal(view.hasManual, Boolean(raw), raw);
    assert.doesNotThrow(() => viewFor({ premium: true, premiumEndsOn: raw }));
  }
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1e20, null, "1798934400000"]) {
    const view = viewFor({
      premium: true,
      premiumDetails: { months: 3, date: { timestamp: bad, kind: "expiry" }, status: "Expires on X" },
    });
    assert.equal(view.dateKind, "unknown", String(bad));
    assert.equal(view.dateText, null, String(bad));
    assert.equal(view.daysText, null, String(bad));
    assert.doesNotThrow(() => viewFor({ premium: true, premiumDetails: { date: { timestamp: bad, kind: "renewal" } } }));
  }
  const ambiguousKind = resolvePremiumDate({
    premiumDetails: { date: { timestamp, kind: "unknown" } },
  });
  assert.equal(ambiguousKind.kind, "unknown");
  assert.equal(ambiguousKind.date, null);
  assert.equal(ambiguousKind.editable, true);
});

test("keeps the day boundary in local time and normalizes Telegram dates by calendar day", () => {
  const original = process.env.TZ;
  try {
    for (const zone of ["America/New_York", "Asia/Yekaterinburg", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      const manual = { premium: true, premiumEndsOn: "2027-01-31", premiumEndsOnSource: "manual" };
      const before = viewFor(manual, "ru", new Date(2027, 0, 30, 23, 59));
      assert.equal(before.days, 1, zone);
      assert.equal(before.daysText, "1 день", zone);
      const today = viewFor(manual, "ru", new Date(2027, 0, 31, 0, 1));
      assert.equal(today.days, 0, zone);
      assert.equal(today.daysText, "Сегодня", zone);
      const passed = viewFor(manual, "ru", new Date(2027, 1, 1, 0, 1));
      assert.equal(passed.days, -1, zone);
      assert.equal(passed.daysText, "Дата прошла", zone);

      const telegram = {
        premium: true,
        premiumDetails: { months: 3, date: { timestamp: 1_798_934_400_000, kind: "expiry" } },
      };
      const telegramView = viewFor(telegram, "ru", new Date(2027, 0, 2, 23, 59));
      assert.equal(telegramView.dateText, "3 января 2027 г.", zone);
      assert.equal(telegramView.days, 1, zone);
      assert.equal(telegramView.daysText, "1 день", zone);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
  const days = viewFor({
    premium: true,
    premiumDetails: { months: 3, date: { timestamp: 1_798_934_400_000, kind: "expiry" } },
  }, "es", new Date(2027, 0, 3, 12));
  assert.equal(days.daysText, "Hoy", "es today is localized");
  assert.equal(viewFor({ premium: true, premiumEndsOn: "2027-01-31" }, "es", new Date(2027, 0, 26, 12)).daysText, "5 días");
  assert.equal(viewFor({ premium: true, premiumEndsOn: "2027-01-31" }, "zh-CN", new Date(2027, 0, 26, 12)).daysText, "5天");
});

test("PremiumDetails renders the compact model with neutral tokens and no period line", async () => {
  const component = await readFile(new URL("../PremiumDetails.jsx", import.meta.url), "utf8");
  assert.match(component, /premiumView\(/);
  assert.match(component, /view\.title/);
  assert.match(component, /premium\.unknownDate|view\.dateLabel/);
  assert.doesNotMatch(component, /premium\.period|Период подписки|details\?\.status/);
  assert.doesNotMatch(component, /[А-Яа-яЁё]/);
  const css = await readFile(new URL("../style.css", import.meta.url), "utf8");
  const blocks = (css.match(/[^{}]+\{[^}]*\}/gu) ?? [])
    .filter((block) => block.slice(0, block.indexOf("{")).includes("premium"));
  assert.ok(blocks.length >= 8);
  const rules = blocks.join("\n");
  for (const legacy of ["#b98aff", "#a76bff", "#d7bdff", "#e2caff", "#d3b8ff"]) {
    assert.equal(rules.includes(legacy), false, legacy);
  }
  assert.match(rules, /\.account-username \.premium-star\s*\{[^}]*color:\s*var\(--premium/);
  assert.match(rules, /\.account-details \.premium-sparkles,\s*\.account-details \.premium-active\s*\{[^}]*color:\s*var\(--premium/);
  assert.match(rules, /\.premium-date-line span:last-child\s*\{[^}]*color:\s*var\(--premium/);
  const pressed = blocks.find((block) => block.includes(".premium-filter[aria-pressed=\"true\"]") && !block.includes(" svg"));
  assert.ok(pressed);
  assert.match(pressed, /var\(--premium/);
  assert.match(pressed, /var\(--bg-active/);
});
