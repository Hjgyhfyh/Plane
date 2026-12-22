import assert from "node:assert/strict";
import { test } from "node:test";
import { languages, validLanguage } from "../language.js";
import { loginEventText } from "../login-event-text.js";
import { releaseText } from "../release-text.js";

const locales = ["ru", "en", "es", "zh-CN"];

function assertLocaleTable(table, label) {
  assert.deepEqual(Object.keys(table).sort(), [...locales].sort(), label);
  const expected = Object.keys(table.ru).sort();
  for (const locale of locales) {
    assert.deepEqual(Object.keys(table[locale]).sort(), expected, `${label}: ${locale}`);
    for (const [key, value] of Object.entries(table[locale])) {
      assert.equal(["string", "function"].includes(typeof value), true, `${label}.${locale}.${key}`);
      if (typeof value === "string") assert.ok(value.trim().length > 0, `${label}.${locale}.${key}`);
    }
  }
}

test("all four locales are selectable and cover every interface string", () => {
  assert.deepEqual(languages.map(({ locale }) => locale), locales);
  for (const language of languages) {
    assert.equal(validLanguage(language.locale), true);
    assert.ok(language.name.trim());
    assert.ok(language.label.trim());
    assert.ok(language.saveError.trim());
  }
  for (const value of ["", "fr", "zh", "EN", null, undefined, { locale: "ru" }]) {
    assert.equal(validLanguage(value), false);
  }
  assertLocaleTable(releaseText, "releaseText");
  assertLocaleTable(loginEventText, "loginEventText");
});
