import assert from "node:assert/strict";
import { test } from "node:test";
import { compareStars, formatStars, starsTotal } from "../catalog-values.js";
import { failureMessage, i18next } from "../i18n.js";
import {
  applyLocalProfileChange,
  attentionState,
  countActiveFilters,
  createRequestGuard,
  createSavedFiltersController,
  defaultFilters,
  filterAccounts,
  filterPanelMaxHeight,
  freshnessState,
  mergeImported,
  normalizeFilters,
  readSavedFilters,
  selectedProfile,
  sessionState,
  sortTags,
  validateSavedFilters,
  validateTags,
} from "../filters.js";

const now = 1_800_000_000_000;
const hour = 60 * 60_000;
const day = 24 * hour;

function sampleAccounts() {
  return [
    {
      id: "1", name: "Alpha", username: "alpha_nick", premium: true,
      twoFactor: true, stars: { amount: "9007199254740993", nanos: 1 }, favorite: true,
      tags: ["vip", "work"],
      sessionHealth: { state: "active", checkedAt: now - 1_000, lastSuccessAt: now - 1_000 },
      freshness: { profile: now - 1_000 },
    },
    {
      id: "2", name: "Beta", premium: false,
      twoFactor: false, stars: { amount: "0", nanos: 0 }, favorite: false, tags: ["vip"],
      sessionHealth: { state: "inactive", code: "SESSION_REVOKED", reason: "revoked", checkedAt: now - 2_000 },
      freshness: { profile: now - 2_000 },
    },
    {
      id: "3", name: "Gamma", premium: false,
      stars: { amount: "0", nanos: 1 }, favorite: false, tags: [],
      sessionHealth: null, freshness: {},
    },
    {
      id: "4", name: "Delta", premium: true,
      twoFactor: null, stars: { amount: "bad", nanos: 0 }, favorite: false, tags: [],
      sessionHealth: { state: "active", checkedAt: now - 2 * day },
      freshness: { profile: now - 2 * day },
    },
    {
      id: "5", name: "Epsilon", premium: false,
      twoFactor: true, favorite: false, tags: ["work"],
      sessionHealth: { state: "unknown", code: "CHECK_FAILED", reason: "failed", checkedAt: now },
      freshness: {},
    },
  ];
}

const ids = (rows) => rows.map(({ id }) => id).join(",");

test("filters accounts by the yes, no and unknown states without network data", () => {
  const rows = sampleAccounts();
  const select = (filters, options = {}) => ids(filterAccounts(rows, { filters, now, ...options }));

  assert.equal(select({ twoFactor: "yes" }), "1,5");
  assert.equal(select({ twoFactor: "no" }), "2");
  assert.equal(select({ twoFactor: "unknown" }), "3,4");

  assert.equal(select({ stars: "yes" }), "1,3");
  assert.equal(select({ stars: "no" }), "2");
  assert.equal(select({ stars: "unknown" }), "4,5");

  assert.equal(select({ session: "active" }), "1,4");
  assert.equal(select({ session: "inactive" }), "2");
  assert.equal(select({ session: "unknown" }), "3,5");

  assert.equal(select({ freshness: "fresh" }), "1,2");
  assert.equal(select({ freshness: "stale" }), "4");
  assert.equal(select({ freshness: "unknown" }), "3,5");

  assert.equal(select({ attention: "yes" }), "2,4,5");
  assert.equal(select({ attention: "no" }), "1");
  assert.equal(select({ attention: "unknown" }), "3");

  assert.equal(select({ favorite: "yes" }), "1");
  assert.equal(select({ favorite: "no" }), "2,3,4,5");
  assert.equal(select({ favorite: "unknown" }), "");

  assert.equal(select({ tag: "vip" }), "1,2");
  assert.equal(select({ tag: "work" }), "1,5");
  assert.equal(select({ tag: "missing" }), "");

  assert.equal(select({}, { premiumOnly: true }), "1,4");
  assert.equal(select({}, { query: "ALPHA" }), "1");
  assert.equal(select({}, { query: "@alpha_nick" }), "1");
  assert.equal(select({}, { query: "2" }), "2");

  assert.equal(select({ favorite: "yes", stars: "yes" }), "1");
  assert.equal(select({ session: "unknown", stars: "yes" }), "3");
  assert.equal(select({}), "1,2,3,4,5");
});

test("normalizes damaged or unknown filter values to neutral defaults", () => {
  assert.deepEqual(normalizeFilters(undefined), defaultFilters);
  assert.deepEqual(normalizeFilters(null), defaultFilters);
  assert.deepEqual(normalizeFilters({ favorite: "maybe", stars: true, session: "yes", freshness: 1, tag: 42, extra: "x" }), defaultFilters);
  const tagged = normalizeFilters({ favorite: "yes", stars: "unknown", session: "inactive", freshness: "stale", attention: "no", tag: "  vip  " });
  assert.deepEqual(tagged, {
    favorite: "yes", tag: "vip", twoFactor: "any", stars: "unknown",
    session: "inactive", freshness: "stale", attention: "no",
  });
  assert.equal(countActiveFilters({ filters: defaultFilters }), 0);
  assert.equal(countActiveFilters({ query: " alpha ", premiumOnly: true, filters: tagged }), 8);
});

test("keeps exact Stars values through BigInt nanos, filtering and sorting", () => {
  assert.equal(starsTotal({ amount: "9223372036854775807", nanos: 999999999 }), 9223372036854775807n * 1_000_000_000n + 999999999n);
  for (const bad of [null, undefined, {}, { amount: 5, nanos: 0 }, { amount: "5.5", nanos: 0 }, { amount: "5", nanos: 1.2 }]) {
    assert.equal(starsTotal(bad), null);
  }
  const lower = { stars: { amount: "9223372036854775807", nanos: 1 } };
  const higher = { stars: { amount: "9223372036854775807", nanos: 2 } };
  assert.equal(compareStars(lower, higher), 1);
  assert.equal(compareStars(higher, lower), -1);
  assert.equal(compareStars(lower, { stars: { amount: "bad", nanos: 0 } }), -1);
  assert.equal(compareStars({ stars: { amount: "bad", nanos: 0 } }, lower), 1);
  assert.equal(compareStars({}, {}), 0);
  assert.equal(formatStars(lower.stars).replace(/\s/gu, ""), "9223372036854775807,000000001");
  for (const locale of ["ru", "en", "es", "zh-CN"]) {
    assert.equal(formatStars({ amount: "bad", nanos: 0 }, locale), null, locale);
    assert.equal(formatStars(undefined, locale), null, locale);
  }

  const rows = sampleAccounts();
  assert.equal(ids(filterAccounts(rows, { sort: "stars", now })), "1,3,2,4,5");
  assert.equal(ids(filterAccounts(rows, { sort: "oldest", now })), "5,4,3,2,1");
  assert.equal(ids(filterAccounts(rows, { sort: "az", now })).split(",")[0], "1");
});

test("account name sorting uses the active locale while keeping the Russian default", () => {
  const rows = [
    { id: "1", name: "Яблоко" },
    { id: "2", name: "Alpha" },
    { id: "3", name: "上海" },
    { id: "4", name: "北京" },
  ];
  assert.equal(ids(filterAccounts(rows, { sort: "az" })), "1,2,3,4");
  assert.equal(ids(filterAccounts(rows, { sort: "az", locale: "ru" })), "1,2,3,4");
  assert.equal(ids(filterAccounts(rows, { sort: "az", locale: "en" })), "2,1,3,4");
  assert.equal(ids(filterAccounts(rows, { sort: "az", locale: "zh-CN" })), "4,3,2,1");
  assert.equal(ids(filterAccounts(rows, { sort: "za", locale: "en" })), "4,3,1,2");
});

test("validates local tags and saved filters and drops damaged stored settings", () => {
  assert.deepEqual(validateTags(["  work ", "vip", "work"]), ["work", "vip"]);
  assert.deepEqual(validateTags([]), []);
  for (const bad of [null, "vip", [1], [{}], ["x".repeat(33)], Array.from({ length: 21 }, (_, index) => "t" + index), ["bad\u0000tag"]]) {
    assert.throws(() => validateTags(bad), TypeError);
  }

  const saved = [{
    id: "filter-0001", name: "  Работа  ", query: " alpha ", premiumOnly: true,
    filters: { favorite: "yes", tag: " work ", twoFactor: "unknown", stars: "yes", bad: 1 },
  }];
  assert.deepEqual(validateSavedFilters(saved), [{
    id: "filter-0001", name: "Работа", query: "alpha", premiumOnly: true,
    filters: { ...defaultFilters, favorite: "yes", tag: "work", twoFactor: "unknown", stars: "yes" },
  }]);
  const invalid = [
    null, {}, Array.from({ length: 21 }, (_, index) => ({ ...saved[0], id: `filter-000${index}`, name: "N" + index })),
    [{ ...saved[0], id: "short" }],
    [saved[0], { ...saved[0] }],
    [saved[0], { ...saved[0], id: "filter-0002", name: "работа" }],
    [{ ...saved[0], name: "  " }],
    [{ ...saved[0], name: "x".repeat(41) }],
    [{ ...saved[0], premiumOnly: "yes" }],
    [{ ...saved[0], query: 5 }],
    [{ ...saved[0], filters: [] }],
  ];
  for (const bad of invalid) assert.throws(() => validateSavedFilters(bad), TypeError);

  assert.deepEqual(readSavedFilters(undefined), []);
  assert.deepEqual(readSavedFilters("{broken"), []);
  assert.deepEqual(readSavedFilters(JSON.stringify([{ bad: true }])), []);
  assert.deepEqual(readSavedFilters(JSON.stringify(saved)), validateSavedFilters(saved));
});

test("tag and saved-filter validation errors carry codes that translate for every locale", () => {
  /** @type {[unknown, string, Record<string, unknown>][]} */
  const tagCases = [
    [null, "TAGS_LIST_REQUIRED", {}],
    ["vip", "TAGS_LIST_REQUIRED", {}],
    [Array.from({ length: 21 }, (_, index) => "t" + index), "TAGS_LIMIT", { limit: 20 }],
    [[1], "TAG_INVALID", {}],
    [["x".repeat(33)], "TAG_TOO_LONG", { max: 32 }],
    [["bad\u0000tag"], "TAG_CHARACTERS_INVALID", {}],
  ];
  for (const [value, code, params] of tagCases) {
    assert.throws(() => validateTags(value), (error) => {
      const failure = /** @type {TypeError & { code?: string, params?: unknown }} */ (error);
      assert.ok(failure instanceof TypeError);
      assert.equal(failure.code, code);
      assert.deepEqual(failure.params, params);
      for (const locale of ["ru", "en", "es", "zh-CN"]) {
        const t = i18next.getFixedT(locale);
        const message = failureMessage(failure, t);
        assert.equal(message, t(`errors.${code}`, { ...params }));
        if (locale !== "ru") assert.doesNotMatch(message, /[А-Яа-яЁё]/);
      }
      return true;
    });
  }
  const valid = { id: "filter-0001", name: "Work", query: "", premiumOnly: false, filters: {} };
  /** @type {[unknown, string, Record<string, unknown>][]} */
  const filterCases = [
    [null, "FILTERS_LIST_INVALID", {}],
    [Array.from({ length: 21 }, (_, index) => ({ ...valid, id: `filter-${String(index).padStart(4, "0")}` })),
      "FILTERS_LIMIT", { limit: 20 }],
    [[null], "FILTER_INVALID", {}],
    [[{ ...valid, id: "short" }], "FILTER_ID_INVALID", {}],
    [[{ ...valid, name: "  " }], "FILTER_NAME_INVALID", { max: 40 }],
    [[{ ...valid, name: "x".repeat(41) }], "FILTER_NAME_INVALID", { max: 40 }],
    [[valid, { ...valid, id: "filter-0002", name: "work" }], "FILTER_NAME_DUPLICATE", {}],
    [[{ ...valid, query: 5 }], "FILTER_QUERY_INVALID", {}],
    [[{ ...valid, premiumOnly: "yes" }], "FILTER_PREMIUM_INVALID", {}],
    [[{ ...valid, filters: [] }], "FILTER_CONDITIONS_INVALID", {}],
  ];
  for (const [value, code, params] of filterCases) {
    assert.throws(() => validateSavedFilters(value), (error) => {
      const failure = /** @type {TypeError & { code?: string, params?: unknown }} */ (error);
      assert.ok(failure instanceof TypeError);
      assert.equal(failure.code, code);
      assert.deepEqual(failure.params, params);
      for (const locale of ["ru", "en", "es", "zh-CN"]) {
        const t = i18next.getFixedT(locale);
        const message = failureMessage(failure, t);
        assert.equal(message, t(`errors.${code}`, { ...params }));
        if (locale !== "ru") assert.doesNotMatch(message, /[А-Яа-яЁё]/);
      }
      return true;
    });
  }
});

test("tag options are sorted with the active locale collator", () => {
  const tags = ["apple", "Яблоко", "10", "2", "apple"];
  for (const locale of ["ru", "en", "es", "zh-CN"]) {
    const expected = Array.from(new Set(tags))
      .sort((first, second) => new Intl.Collator(locale, { sensitivity: "base", numeric: true }).compare(first, second));
    assert.deepEqual(sortTags(tags, locale), expected, locale);
  }
  assert.notDeepEqual(sortTags(tags, "ru"), sortTags(tags, "en"));
});

test("keeps re-imported profiles in place and matches backend order for equal added_at", () => {
  const rows = [
    { id: "3", name: "Newest", addedAt: 300 },
    { id: "2", name: "Middle", addedAt: 200 },
    { id: "1", name: "Oldest", addedAt: 100 },
  ];
  const reimported = mergeImported(rows, [{ id: "1", name: "Oldest refreshed", addedAt: 100 }]);
  assert.equal(ids(reimported), "3,2,1");
  assert.equal(reimported[2].name, "Oldest refreshed");
  assert.equal(ids(rows), "3,2,1");

  assert.equal(ids(mergeImported(rows, [{ id: "4", addedAt: 400 }])), "4,3,2,1");
  assert.equal(ids(mergeImported(rows, [{ id: "5", addedAt: 250 }])), "3,5,2,1");
  assert.equal(ids(mergeImported(rows, [{ id: "1", addedAt: 100 }, { id: "4", addedAt: 400 }])), "4,3,2,1");

  const tied = [{ id: "B", addedAt: 500 }, { id: "A", addedAt: 500 }];
  assert.equal(ids(mergeImported(tied, [{ id: "A", addedAt: 500, name: "A again" }])), "B,A");
  assert.equal(ids(mergeImported(tied, [{ id: "C", addedAt: 500 }])), "C,B,A");
  assert.equal(ids(mergeImported(tied, [{ id: "D", addedAt: 500 }, { id: "C", addedAt: 500 }])), "C,D,B,A");
  assert.equal(ids(filterAccounts(mergeImported(tied, [{ id: "C", addedAt: 500 }]), { sort: "recent" })), "C,B,A");
  assert.equal(ids(filterAccounts(mergeImported(tied, [{ id: "C", addedAt: 500 }]), { sort: "oldest" })), "A,B,C");

  const local = applyLocalProfileChange(tied, "A", "favorite", true);
  assert.equal(local[1].favorite, true);
  assert.equal(tied[1].favorite, undefined);
  assert.equal(applyLocalProfileChange(local, "A", "favorite", true)[1], local[1]);
});

test("discards late list responses after local edits, newer reloads and selection changes", async () => {
  const guard = createRequestGuard();
  let releaseInitial;
  const initial = guard.run(() => new Promise((resolve) => { releaseInitial = resolve; }));
  let rows = [{ id: "101", favorite: false, tags: [] }, { id: "102", favorite: false, tags: [] }];
  let selected = "102";
  let user = selectedProfile(rows, selected);
  assert.equal(user.id, "102");
  rows = applyLocalProfileChange(rows, "102", "favorite", true);
  let local = false;
  const edit = guard.run(async () => {
    local = true;
    return [{ id: "101", favorite: false, tags: [] }, { id: "102", favorite: true, tags: [] }];
  });
  const edited = await edit;
  assert.equal(edited.ok, true);
  if (edited.ok) rows = edited.value;
  releaseInitial([{ id: "101", favorite: false, tags: [] }]);
  const late = await initial;
  assert.deepEqual(late, { ok: false, stale: true });
  if (late.ok) rows = late.value;
  assert.equal(selected, "102");
  user = selectedProfile(rows, selected);
  assert.equal(user.id, "102");
  assert.equal(user.favorite, true);
  assert.equal(local, true);

  const guard2 = createRequestGuard();
  let releaseOld;
  let releaseNew;
  const oldRequest = guard2.run(() => new Promise((resolve) => { releaseOld = resolve; }));
  const newRequest = guard2.run(() => new Promise((resolve) => { releaseNew = resolve; }));
  releaseOld([{ id: "old" }]);
  assert.deepEqual(await oldRequest, { ok: false, stale: true });
  releaseNew([{ id: "new" }]);
  assert.deepEqual(await newRequest, { ok: true, value: [{ id: "new" }] });

  const guard3 = createRequestGuard();
  let rejectOld;
  const failingOld = guard3.run(() => new Promise((_, reject) => { rejectOld = reject; }));
  guard3.invalidate();
  rejectOld(new Error("synthetic late failure"));
  assert.deepEqual(await failingOld, { ok: false, stale: true });
  assert.deepEqual(await guard3.run(async () => { throw new Error("current failure"); }),
    { ok: false, stale: false, error: new Error("current failure") });
});

test("flags partial failures on an active session and fits the filter panel into the window", () => {
  const partial = {
    id: "9",
    sessionHealth: {
      state: "active", code: "CHECK_FAILED", reason: "Stars unavailable",
      checkedAt: now, lastSuccessAt: now,
    },
    freshness: { profile: now },
  };
  assert.equal(sessionState(partial), "active");
  assert.equal(freshnessState(partial, now), "fresh");
  assert.equal(attentionState(partial, now), "yes");
  assert.equal(ids(filterAccounts([partial], { filters: { attention: "yes" }, now })), "9");
  const healthy = { ...partial, sessionHealth: { state: "active", checkedAt: now, lastSuccessAt: now } };
  assert.equal(attentionState(healthy, now), "no");

  assert.equal(filterPanelMaxHeight(535, 265), 258);
  assert.equal(filterPanelMaxHeight(714, 280), 340);
  assert.equal(filterPanelMaxHeight(200, 250), 120);
});

test("late initial saved-filter loads cannot revert newer saves or deletions", async () => {
  let releaseLoad;
  let stored = [];
  const updates = [];
  const controller = createSavedFiltersController({
    load: () => new Promise((resolve) => { releaseLoad = resolve; }),
    save: async (next) => {
      stored = [...next];
      return stored;
    },
    onChange: (value) => updates.push(value),
  });
  const saved = [{
    id: "filter-0001", name: "Работа", query: "", premiumOnly: false, filters: { ...defaultFilters },
  }];

  const initial = controller.load();
  assert.deepEqual(await controller.persist(saved), { ok: true, value: saved });
  assert.deepEqual(controller.values(), saved);
  releaseLoad([]);
  assert.deepEqual(await initial, { ok: false, stale: true });
  assert.deepEqual(controller.values(), saved);
  assert.deepEqual(updates.at(-1), saved);

  const deleting = controller.load();
  assert.deepEqual(await controller.persist([]), { ok: true, value: [] });
  releaseLoad(saved);
  assert.deepEqual(await deleting, { ok: false, stale: true });
  assert.deepEqual(controller.values(), []);
  assert.deepEqual(updates.at(-1), []);
  assert.equal(stored.length, 0);

  const fresh = controller.load();
  releaseLoad(saved);
  assert.deepEqual(await fresh, { ok: true, value: saved });
  assert.deepEqual(controller.values(), saved);

  const broken = createSavedFiltersController({
    load: async () => [],
    save: async () => { throw new Error("synthetic offline"); },
  });
  const failure = await broken.persist(saved);
  assert.equal(failure.ok, false);
  assert.equal(failure.error.message, "synthetic offline");
  assert.deepEqual(broken.values(), []);
});
