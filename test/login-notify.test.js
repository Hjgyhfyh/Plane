import assert from "node:assert/strict";
import { test } from "node:test";
import { createLoginWatcher, loginNotification, loginNotificationLocales } from "../desktop/login-notify.mjs";

test("sign-in notifications are neutral and never include personal data or codes", () => {
  assert.deepEqual(loginNotification("ru"), { title: "Новое событие входа", body: "Plane" });
  assert.deepEqual(loginNotification("unknown"), loginNotification("ru"));
  assert.deepEqual([...loginNotificationLocales].sort(), ["en", "es", "ru", "zh-CN"]);
  for (const locale of loginNotificationLocales) {
    const payload = loginNotification(locale);
    assert.equal(payload.body, "Plane");
    assert.equal(typeof payload.title, "string");
    assert.ok(payload.title.length > 2);
    assert.doesNotMatch(JSON.stringify(payload), /\d{4,}|@|\+|Piter|Ivan|12345/iu);
  }
});

test("notifications appear only during an explicit watch and the same event is never repeated", () => {
  const shown = [];
  let enabled = true;
  const watcher = createLoginWatcher({
    isEnabled: () => enabled,
    show: (payload) => {
      shown.push(payload);
      return true;
    },
  });
  assert.equal(watcher.notify("101", 17), false);
  const firstSession = watcher.start("101", "ru");
  assert.equal(Number.isInteger(firstSession), true);
  assert.equal(watcher.notify("102", 17), false);
  assert.equal(watcher.notify("101", 0), false);
  assert.equal(watcher.notify("101", "17"), false);
  assert.equal(watcher.notify("101", 17), true);
  assert.equal(watcher.notify("101", 17), false);
  assert.deepEqual(shown, [{ title: "Новое событие входа", body: "Plane" }]);

  enabled = false;
  assert.equal(watcher.notify("101", 18), false);
  enabled = true;
  assert.equal(watcher.notify("101", 18), false);

  const secondSession = watcher.start("102", "en");
  assert.equal(Number.isInteger(secondSession), true);
  assert.equal(watcher.notify("101", 19), false);
  assert.equal(watcher.notify("102", 17), true);
  assert.deepEqual(shown.at(-1), { title: "New sign-in event", body: "Plane" });

  watcher.stop(firstSession);
  assert.equal(watcher.notify("102", 19), true);
  watcher.stop(secondSession);
  assert.equal(watcher.notify("102", 20), false);

  assert.equal(watcher.start("not-a-number", "ru"), null);
  assert.equal(watcher.notify("101", 21), false);
  assert.notEqual(watcher.start("101", "unknown-locale"), null);
  assert.equal(watcher.notify("101", 21), true);
  assert.deepEqual(shown.at(-1), { title: "Новое событие входа", body: "Plane" });
  watcher.stop();
  assert.equal(watcher.notify("101", 22), false);
});

test("a failed system notification does not report success and does not retry the same event", () => {
  let calls = 0;
  const watcher = createLoginWatcher({
    isEnabled: () => true,
    show: () => {
      calls++;
      return false;
    },
  });
  watcher.start("101", "ru");
  assert.equal(watcher.notify("101", 31), false);
  assert.equal(watcher.notify("101", 31), false);
  assert.equal(calls, 1);
});
