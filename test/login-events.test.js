import assert from "node:assert/strict";
import { test } from "node:test";
import { canRevealLoginCode, loginHistoryWindow, recognizeLoginEvent, trimLoginHistory } from "../login-events.js";
import { loginEventAge, loginEventText } from "../login-event-text.js";

const now = Date.parse("2026-03-21T14:00:00Z");
const receivedAt = now - 42_000;
const message = (text, fields) => ({
  _: "message", id: 21, peerId: { _: "peerUser", userId: 777000 }, date: receivedAt / 1_000,
  message: text, ...fields,
});

test("recognizes unambiguous login-code headings in four languages using the Telegram timestamp", () => {
  for (const [text, code] of [
    ["Код для входа в Telegram: 12345. Никому не сообщайте код.", "12345"],
    ["Ваш код для входа в аккаунт Telegram: 12345. Дата: 21.03.2026 14:01", "12345"],
    ["Login code: 01-23-456. Don't share it.\n21/03/2026 14:01", "0123456"],
    ["Your Telegram sign-in code: 1-2-3-4-5. Date: 2026-03-21 14:01", "12345"],
    ["Tu código de inicio de sesión: 123456. No lo compartas. 21/03/2026 14:01", "123456"],
    ["Su código de acceso a Telegram: 123-456. Fecha: 21/03/2026", "123456"],
    ["Telegram 登录验证码：１２３４５。请勿告知他人。2026年3月21日 14:01", "12345"],
    ["您的 Telegram 登录验证码：12345。请勿告知他人。", "12345"],
  ]) {
    const event = recognizeLoginEvent(message(text), now);
    assert.deepEqual(event, { type: "login_code", id: 21, receivedAt, code });
    assert.equal(canRevealLoginCode(event, receivedAt + 599_999), true);
    assert.equal(canRevealLoginCode(event, receivedAt + 600_000), false);
  }
});

test("handles settings and new sign-in notifications without interpreting other numbers as codes", () => {
  for (const text of [
    "Two-step verification settings changed.\nReference 12345", "Two-step verification settings have been updated. 12345",
    "Настройки двухэтапной проверки изменены. 12345", "Настройки двухэтапной проверки были изменены. 12345",
    "Двухэтапная проверка изменена. 12345",
    "Se actualizó la verificación en dos pasos. 12345", "Se cambió la configuración de la verificación en dos pasos. 12345",
    "Verificación en dos pasos actualizada. 12345",
    "两步验证设置已更改。12345", "两步验证设置已更新。12345",
  ]) {
    assert.deepEqual(recognizeLoginEvent(message(text), now), { type: "settings_changed", id: 21, receivedAt });
  }
  for (const text of [
    "New login. 2026-03-21 08:15", "New login from Plane. 2026-03-21 08:15", "Новый вход. 21.03.2026 08:15",
    "Новый вход в Telegram. 21.03.2026 08:15", "Вход с нового устройства. 21.03.2026 08:15",
    "Nuevo inicio de sesión. 21/03/2026 08:15", "Nuevo inicio de sesión en Plane. 21/03/2026 08:15",
    "新的登录。2026年3月21日 08:15", "新设备登录提醒。2026年3月21日 08:15",
  ]) {
    assert.deepEqual(recognizeLoginEvent(message(text), now), { type: "new_login", id: 21, receivedAt });
  }
  for (const text of [
    "Login code: 12345 / 67890", "Login code: 12345. Another number 98765.", "Login code: 12345.6789",
    "Login code: 12345. Another code: -98765.", "Login code: 12345-", "Login code: 12345--",
    "Login code: 1--2-3-4-5",
    "Login code: 12345678", "Код входа: 1234", "Código de inicio de sesión: 12345 67890",
    "登录验证码：2026-03-21", "An account number is 12345.", "Your login code was changed. 12345",
    "Use the login code: 12345", "Votre code de connexion : 12345", "Login code: 12345. Two-step verification settings changed. 67890",
  ]) assert.equal(recognizeLoginEvent(message(text, { entities: [{ _: "messageEntityBold" }] }), now), null, text);

  for (const fields of [
    { out: true }, { fwdFrom: {} }, { media: { _: "messageMediaPhoto" } }, { _: "messageService" },
    { fromId: { _: "peerUser", userId: 12 } }, { peerId: { _: "peerUser", userId: 12 } },
    { date: (now - loginHistoryWindow - 1000) / 1000 }, { date: (now + 61_000) / 1000 }, { date: NaN },
  ]) assert.equal(recognizeLoginEvent(message("Login code: 12345", fields), now), null);
});

test("retention keeps only distinct times and event types in a bounded window", () => {
  const rows = Array.from({ length: 102 }, (_, index) => ({
    type: "login_code", receivedAt: now - 1_000 * index, id: index, text: "synthetic", code: "12345",
  }));
  const result = trimLoginHistory([...rows, ...rows, { type: "new_login", receivedAt: now - loginHistoryWindow },
    { type: "unknown", receivedAt: now }, { type: { toString: true }, receivedAt: now }], now);
  assert.equal(result.length, 100);
  assert.deepEqual(result[0], { type: "login_code", receivedAt: now });
  assert.deepEqual(result.at(-1), { type: "login_code", receivedAt: now - 99_000 });
});

test("formats elapsed receipt time with the selected locale across a date boundary", () => {
  const midnight = Date.parse("2026-03-22T00:00:20Z");
  for (const [locale, text] of [
    ["ru", "Получено 42 сек. назад"], ["en", "Received 42 sec. ago"],
    ["es", "Recibido hace 42 s"], ["zh-CN", "42秒前收到"],
  ]) {
    const relative = new Intl.RelativeTimeFormat(locale, { style: "short" });
    assert.equal(loginEventText[locale].received(loginEventAge(midnight, midnight - 42_000, relative)), text);
    assert.equal(loginEventAge(midnight, midnight + 60_000, relative), relative.format(-0, "second"));
    assert.equal(loginEventAge(midnight, midnight - 86_400_000, relative), relative.format(-1, "day"));
  }
});
