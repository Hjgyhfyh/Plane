import assert from "node:assert/strict";
import { test } from "node:test";
import { i18next } from "../i18n.js";
import {
  inactiveSnapshot, localBatchSummary, mergeProfiles, removeFromCatalogue,
  runLocalBatch, sameConfirmation, selectionSnapshot,
} from "../local-accounts.js";

const row = (id, { inactive = false, version = `version-${id}` } = {}) => ({
  id, name: `Name ${id}`, sessionVersion: version,
  sessionHealth: { state: inactive ? "inactive" : "active" },
});

test("inactive confirmation freezes only the inactive composition with session versions", () => {
  const list = [
    row("101", { inactive: true }),
    row("102"),
    row("103", { inactive: true, version: "version-103-old" }),
  ];
  const snapshot = inactiveSnapshot(list);
  assert.deepEqual(snapshot, [
    { id: "101", name: "Name 101", version: "version-101" },
    { id: "103", name: "Name 103", version: "version-103-old" },
  ]);
  assert.equal(snapshot.filter(({ id }) => id === "102").length, 0);

  // Same records in another order are still the same confirmation.
  assert.equal(sameConfirmation(snapshot, [...snapshot].reverse()), true);
  // A new inactive account, a replaced version or a resumed account requires a new confirmation.
  assert.equal(sameConfirmation(snapshot, [...snapshot, { id: "102", version: "version-102" }]), false);
  assert.equal(sameConfirmation(snapshot, [
    snapshot[0], { id: "103", name: "Name 103", version: "version-103-new" },
  ]), false);
  assert.equal(sameConfirmation(snapshot, [snapshot[0]]), false);
  assert.equal(sameConfirmation(null, snapshot), false);
});

test("selection reports hidden-by-filter accounts and keeps their versions", () => {
  const list = [
    row("101", { inactive: true }),
    row("102", { inactive: true }),
    row("103", { inactive: true }),
  ];
  const marked = new Set(["101", "102", "103"]);
  const visibleIds = new Set(["101", "103"]);
  const snapshot = selectionSnapshot(list, marked, visibleIds);
  assert.deepEqual(snapshot, [
    { id: "101", name: "Name 101", version: "version-101", hidden: false },
    { id: "102", name: "Name 102", version: "version-102", hidden: true },
    { id: "103", name: "Name 103", version: "version-103", hidden: false },
  ]);
  assert.equal(snapshot.filter(({ hidden }) => hidden).length, 1);
});

test("a late deletion result removes only its own account and keeps a newly selected card", () => {
  const state = {
    rows: [row("101", { inactive: true }), row("102", { inactive: true }), row("103")],
    selected: "102",
    marked: new Set(["101", "102"]),
  };
  const next = removeFromCatalogue(state, ["101"]);
  assert.deepEqual(next.rows.map(({ id }) => id), ["102", "103"]);
  assert.equal(next.selected, "102");
  assert.deepEqual([...next.marked], ["102"]);

  const removedSelected = removeFromCatalogue(next, ["102"]);
  assert.equal(removedSelected.selected, null);
  assert.deepEqual([...removedSelected.marked], []);
  assert.deepEqual(removedSelected.rows.map(({ id }) => id), ["103"]);
});

test("merges only the updated local profiles into the displayed list", () => {
  const rows = [row("101"), row("102")];
  const merged = mergeProfiles(rows, [{ ...rows[0], favorite: true, tags: ["Работа"] }]);
  assert.equal(merged[0].favorite, true);
  assert.deepEqual(merged[0].tags, ["Работа"]);
  assert.equal(merged[1].favorite, undefined);
  assert.deepEqual(merged[1].tags, undefined);
});

test("local batch runs sequentially, reports progress, cancellation and exact results", async () => {
  const targets = [
    { id: "101", name: "First", version: "v1" },
    { id: "102", name: "Second", version: "v2" },
    { id: "103", name: "Third", version: "v3" },
  ];
  const controller = new AbortController();
  const progress = [];
  let active = 0;
  let maxActive = 0;
  const order = [];
  const summary = await runLocalBatch(targets, async (target) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    order.push(target.id);
    active--;
    if (target.id === "101") controller.abort();
    return { id: target.id, favorite: true };
  }, {
    signal: controller.signal,
    onProgress: (done, total, last) => progress.push([done, total, last.id, last.state]),
  });
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ["101"]);
  assert.deepEqual(progress, [[1, 3, "101", "done"]]);
  assert.equal(summary.cancelled, true);
  assert.deepEqual(summary.results.map(({ id, state }) => [id, state]), [
    ["101", "done"], ["102", "cancelled"], ["103", "cancelled"],
  ]);
  assert.deepEqual(summary.done.map(({ id }) => id), ["101"]);
  assert.match(localBatchSummary(summary), /Готово: 1 из 3\./);
  assert.match(localBatchSummary(summary), /Остальные не отправлялись\./);

  const mixed = await runLocalBatch(targets, async (target) => {
    if (target.id === "101") throw Object.assign(new Error("Аккаунт уже изменён."), { status: 409 });
    if (target.id === "102") throw new Error("Локальная ошибка.");
    return { id: target.id };
  });
  assert.deepEqual(mixed.results.map(({ id, state }) => [id, state]), [
    ["101", "skipped"], ["102", "failed"], ["103", "done"],
  ]);
  const text = localBatchSummary(mixed);
  assert.match(text, /Готово: 1 из 3\./);
  assert.match(text, /Пропущено \(аккаунт изменён\): 1\./);
  assert.match(text, /Ошибок: 1\./);
});

test("local batch summary follows the active locale and keeps Russian as the default fallback", () => {
  const summary = {
    results: [{}, {}, {}], done: [{}], skipped: [{}], failed: [{}], cancelled: true,
  };
  assert.equal(localBatchSummary(summary),
    "Готово: 1 из 3. Пропущено (аккаунт изменён): 1. Ошибок: 1. Остальные не отправлялись.");
  const expected = {
    en: "Done: 1 of 3. Skipped (account changed): 1. Errors: 1. The rest were not sent.",
    es: "Listo: 1 de 3. Omitidas (cuenta modificada): 1. Errores: 1. Las demás no se enviaron.",
    "zh-CN": "完成：1 / 3。 已跳过（账号已更改）：1。 错误：1。 其余未发送。",
  };
  for (const [locale, text] of Object.entries(expected)) {
    const actual = localBatchSummary(summary, i18next.getFixedT(locale));
    assert.equal(actual, text, locale);
    assert.doesNotMatch(actual, /[А-Яа-яЁё]/, locale);
  }
});
