import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { openBackups } from "../backups.js";
import { filterAccounts, mergeImported } from "../filters.js";
import { failureMessage, i18next } from "../i18n.js";
import { startPlane } from "../plane-server.js";
import { temporaryDirectory } from "./fixtures.js";

const ids = (rows) => rows.map(({ id }) => id).join(",");

test("favorite, tags and addition order survive profile refresh, reimport and restart", async (t) => {
  const directory = await temporaryDirectory(t);
  let backups = openBackups(directory);
  try {
    backups.save({ id: "101", name: "Older", twoFactor: true }, "synthetic-session-101");
    backups.save({ id: "102", name: "Newer", twoFactor: false }, "synthetic-session-102");
    const original = backups.profile("101");
    assert.equal(original.favorite, false);
    assert.deepEqual(original.tags, []);

    assert.equal(backups.setFavorite("101", true).favorite, true);
    assert.equal(backups.setFavorite("101", true).favorite, true);
    assert.deepEqual(backups.setTags("101", ["work", "vip", "work"]).tags, ["vip", "work"]);
    assert.equal(backups.setFavorite("999", true), null);
    assert.equal(backups.setTags("999", ["x"]), null);
    assert.equal(backups.setLocal("999", { favorite: true }), null);
    assert.equal(backups.setLocal("101", { favorite: false }).favorite, false);
    assert.equal(backups.setLocal("101", { favorite: true }).favorite, true);
    assert.deepEqual(backups.setLocal("101", { tags: ["z", "a", "z"] }).tags, ["a", "z"]);
    assert.throws(() => backups.setLocal("101", { favorite: false, tags: ["bad\u0000"] }), TypeError);
    assert.equal(backups.profile("101").favorite, true);
    assert.deepEqual(backups.profile("101").tags, ["a", "z"]);
    assert.deepEqual(backups.setTags("101", ["work", "vip", "work"]).tags, ["vip", "work"]);

    const entry = backups.sessionEntry("101");
    const refreshed = backups.updateProfile("101", entry.version, { name: "Refreshed", twoFactor: false },
      { state: "active", checkedAt: 555 }, { profile: 555 });
    assert.equal(refreshed.name, "Refreshed");
    assert.equal(refreshed.twoFactor, false);
    assert.equal(refreshed.favorite, true);
    assert.deepEqual(refreshed.tags, ["vip", "work"]);
    assert.equal(refreshed.addedAt, original.addedAt);

    const reimported = backups.save({
      id: "101", name: "Reimported", favorite: false, tags: ["ignored"],
    }, entry.session, { profile: 777 });
    assert.equal(reimported.favorite, true);
    assert.deepEqual(reimported.tags, ["vip", "work"]);
    assert.equal(reimported.addedAt, original.addedAt);
    assert.equal(ids(backups.list()), "102,101");

    assert.deepEqual(backups.setTags("101", ["work"]).tags, ["work"]);
    const db = new Database(join(directory, "accounts.sqlite"));
    try {
      assert.deepEqual(db.prepare("SELECT name FROM tags ORDER BY name").pluck().all(), ["work"]);
    } finally {
      db.close();
    }
    backups.close();
    backups = openBackups(directory);
    const reopened = backups.profile("101");
    assert.equal(reopened.favorite, true);
    assert.deepEqual(reopened.tags, ["work"]);
    assert.equal(reopened.addedAt, original.addedAt);
    assert.equal(ids(backups.list()), "102,101");
    assert.equal(backups.remove("101").changes, 1);
    assert.equal(backups.profile("101"), null);
  } finally {
    backups.close();
  }
});

test("equal added_at ordering is stable through reimport, restart and UI merge", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  let backups = openBackups(directory);
  try {
    backups.save({ id: "201", name: "First" }, "synthetic-session-201");
    backups.save({ id: "202", name: "Second" }, "synthetic-session-202");
    backups.save({ id: "203", name: "Third" }, "synthetic-session-203");
    backups.close();

    let db = new Database(path);
    try {
      db.prepare("UPDATE account_local SET added_at = 500").run();
    } finally {
      db.close();
    }
    backups = openBackups(directory);
    const equalRows = backups.list();
    assert.equal(ids(equalRows), "203,202,201");
    assert.deepEqual(equalRows.map(({ addedAt }) => addedAt), [500, 500, 500]);

    const reimport = backups.save({ id: "201", name: "First reimported" }, backups.session("201"));
    assert.equal(reimport.addedAt, 500);
    const afterReimport = backups.list();
    assert.equal(ids(afterReimport), "203,202,201");
    assert.equal(ids(mergeImported(equalRows, [reimport])), "203,202,201");
    assert.equal(ids(filterAccounts(mergeImported(equalRows, [reimport]), { sort: "recent" })), "203,202,201");
    assert.equal(ids(filterAccounts(mergeImported(equalRows, [reimport]), { sort: "oldest" })), "201,202,203");

    backups.save({ id: "204", name: "Fourth" }, "synthetic-session-204");
    backups.close();
    db = new Database(path);
    try {
      db.prepare("UPDATE account_local SET added_at = 500 WHERE account_id = '204'").run();
    } finally {
      db.close();
    }
    backups = openBackups(directory);
    const expected = ["204", "203", "202", "201"];
    assert.equal(ids(backups.list()), expected.join(","));
    assert.equal(ids(mergeImported(afterReimport, [backups.profile("204")])), expected.join(","));
    assert.equal(ids(filterAccounts(backups.list(), { sort: "recent" })), expected.join(","));
    assert.equal(ids(filterAccounts(backups.list(), { sort: "oldest" })), "201,202,203,204");
    backups.close();
    backups = openBackups(directory);
    assert.equal(ids(backups.list()), expected.join(","));
  } finally {
    backups.close();
  }
});

/**
 * @param {number} port
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string | number>, body?: string | Buffer }} [options]
 * @returns {Promise<{ status: number, body: any }>}
 */
function http(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { Connection: "close", ...headers };
    const finalHeaders = body === undefined ? requestHeaders : { ...requestHeaders, "Content-Length": Buffer.byteLength(body) };
    const req = httpRequest({
      hostname: "127.0.0.1", port, path, method, headers: finalHeaders, agent: false,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : undefined }));
    });
    req.setTimeout(3000, () => req.destroy(new Error(`Timed out: ${method} ${path}`)));
    req.once("error", reject);
    req.end(body);
  });
}

async function launch(directory, clientFactory) {
  const server = await startPlane({
    directory, assets: directory, port: 0,
    clientFactory: clientFactory ?? (() => { throw new Error("Local metadata must not open Telegram"); }),
  });
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const origin = `http://127.0.0.1:${port}`;
  /**
   * @param {string} path
   * @param {{ method?: string, data?: unknown, writeOrigin?: string }} [options]
   */
  function api(path, { method = "GET", data, writeOrigin = origin } = {}) {
    /** @type {Record<string, string>} */
    const headers = {};
    if (data !== undefined) {
      headers["Content-Type"] = "application/json";
      headers.Origin = writeOrigin;
    }
    return http(port, path, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  }
  return { server, api, restart: async () => { await server.shutdown(); return launch(directory, clientFactory); } };
}

test("local favorite, tag and saved-filter API works without Telegram credentials or client calls", async (t) => {
  let current;
  t.after(() => current?.server.shutdown());
  const directory = await temporaryDirectory(t);
  let telegramCalls = 0;
  const clientFactory = () => {
    telegramCalls++;
    throw new Error("Local metadata must not open Telegram");
  };
  const store = openBackups(directory);
  let originalAddedAt;
  try {
    originalAddedAt = store.save({
      id: "101", name: "Local", twoFactor: true, stars: { amount: "1", nanos: 0 },
      sessionHealth: { state: "active", checkedAt: Date.now() },
    }, "synthetic-session-101").addedAt;
    store.save({ id: "102", name: "Other", twoFactor: false }, "synthetic-session-102");
  } finally {
    store.close();
  }
  current = await launch(directory, clientFactory);
  const config = await current.api("/api/config");
    assert.equal(config.status, 200);
    assert.equal(config.body.configured, false);
    assert.deepEqual(telegramCalls, 0);

    assert.equal((await current.api("/api/accounts/101/favorite", { method: "POST", data: { favorite: true } })).body.profile.favorite, true);
    assert.equal((await current.api("/api/accounts/101/favorite", { method: "POST", data: { favorite: false } })).body.profile.favorite, false);
    assert.equal((await current.api("/api/accounts/101/favorite", { method: "POST", data: { favorite: true } })).status, 200);
    assert.equal((await current.api("/api/accounts/101/favorite", { method: "POST", data: { favorite: "yes" } })).status, 400);
    assert.equal((await current.api("/api/accounts/101/favorite", { method: "POST", data: { favorite: true }, writeOrigin: "http://example.test" })).status, 403);
    assert.equal((await current.api("/api/accounts/999/favorite", { method: "POST", data: { favorite: true } })).status, 404);
    assert.equal((await current.api("/api/accounts/abc/favorite", { method: "POST", data: { favorite: true } })).status, 404);

    const tags = await current.api("/api/accounts/101/tags", { method: "POST", data: { tags: ["  work ", "vip", "work"] } });
    assert.equal(tags.status, 200);
    assert.deepEqual(tags.body.profile.tags, ["vip", "work"]);
    assert.equal(tags.body.profile.favorite, true);
    assert.equal(tags.body.profile.addedAt, originalAddedAt);
    for (const data of [{ tags: "vip" }, { tags: ["x".repeat(33)] }, { tags: Array.from({ length: 21 }, (_, index) => "t" + index) }, { tags: ["bad\u0000"] }, { tags: [1] }]) {
      assert.equal((await current.api("/api/accounts/101/tags", { method: "POST", data })).status, 400, JSON.stringify(data));
    }
    assert.equal((await current.api("/api/accounts/999/tags", { method: "POST", data: { tags: ["x"] } })).status, 404);

    const patched = await current.api("/api/accounts/101/local", {
      method: "PATCH", data: { favorite: false, tags: ["  qa ", "vip", "qa"] },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.profile.favorite, false);
    assert.deepEqual(patched.body.profile.tags, ["qa", "vip"]);
    assert.equal(patched.body.profile.addedAt, originalAddedAt);
    const patchedTags = await current.api("/api/accounts/101/local", { method: "PATCH", data: { tags: ["work"] } });
    assert.equal(patchedTags.body.profile.favorite, false);
    assert.deepEqual(patchedTags.body.profile.tags, ["work"]);
    const restored = await current.api("/api/accounts/101/local", {
      method: "PATCH", data: { favorite: true, tags: ["vip", "work"] },
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.profile.favorite, true);
    assert.deepEqual(restored.body.profile.tags, ["vip", "work"]);
    for (const data of [{}, { favorite: "yes" }, { tags: "bad" }, { favorite: false, tags: ["x".repeat(33)] }, []]) {
      assert.equal((await current.api("/api/accounts/101/local", { method: "PATCH", data })).status, 400, JSON.stringify(data));
    }
    assert.equal((await current.api("/api/accounts/101/local", {
      method: "PATCH", data: { favorite: true }, writeOrigin: "http://example.test",
    })).status, 403);
    assert.equal((await current.api("/api/accounts/999/local", { method: "PATCH", data: { favorite: true } })).status, 404);
    assert.equal((await current.api("/api/accounts/abc/local", { method: "PATCH", data: { favorite: true } })).status, 404);
    const afterPatch = (await current.api("/api/accounts")).body.find(({ id }) => id === "101");
    assert.equal(afterPatch.favorite, true);
    assert.deepEqual(afterPatch.tags, ["vip", "work"]);

    assert.deepEqual((await current.api("/api/preferences/filters")).body, { filters: [] });
    const saved = [{
      id: "filter-0001", name: "  Работа  ", query: "alpha", premiumOnly: true,
      filters: { favorite: "yes", tag: "work", twoFactor: "unknown", stars: "yes", session: "any", freshness: "fresh", attention: "any", extra: true },
    }];
    const put = await current.api("/api/preferences/filters", { method: "PUT", data: { filters: saved } });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.filters, [{
      id: "filter-0001", name: "Работа", query: "alpha", premiumOnly: true,
      filters: { favorite: "yes", tag: "work", twoFactor: "unknown", stars: "yes", session: "any", freshness: "fresh", attention: "any" },
    }]);
    for (const data of [{ filters: "nope" }, { filters: [{ ...saved[0], id: "bad" }] }, { filters: [saved[0], { ...saved[0], id: "filter-0002", name: "работа" }] }]) {
      assert.equal((await current.api("/api/preferences/filters", { method: "PUT", data })).status, 400);
    }
    assert.equal((await current.api("/api/preferences/filters", { method: "PUT", data: { filters: saved }, writeOrigin: "http://example.test" })).status, 403);
    assert.deepEqual((await current.api("/api/accounts")).body.map(({ id, favorite, tags: rowTags }) => ({ id, favorite, tags: rowTags })), [
      { id: "102", favorite: false, tags: [] },
      { id: "101", favorite: true, tags: ["vip", "work"] },
    ]);
    assert.deepEqual(telegramCalls, 0);

    current = await current.restart();
    const profile = (await current.api("/api/accounts")).body.find(({ id }) => id === "101");
    assert.equal(profile.favorite, true);
    assert.deepEqual(profile.tags, ["vip", "work"]);
    assert.deepEqual((await current.api("/api/preferences/filters")).body.filters, put.body.filters);
    assert.equal((await current.api("/api/accounts/101/favorite", { method: "POST", data: { favorite: false } })).status, 200);
    assert.equal((await current.api("/api/accounts/101/tags", { method: "POST", data: { tags: [] } })).body.profile.tags.length, 0);
    assert.deepEqual(telegramCalls, 0);
});

test("damaged saved-filter settings read as an empty list without overwriting account data", async (t) => {
  let plane;
  t.after(() => plane?.server.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    store.save({ id: "101", name: "Local" }, "synthetic-session-101");
    store.setFavorite("101", true);
    store.setTags("101", ["keep"]);
    store.saveSetting("saved-filters", "{broken json");
  } finally {
    store.close();
  }
  plane = await launch(directory);
  assert.deepEqual((await plane.api("/api/preferences/filters")).body, { filters: [] });
  const profile = (await plane.api("/api/accounts")).body[0];
  assert.equal(profile.favorite, true);
  assert.deepEqual(profile.tags, ["keep"]);
});

test("local metadata validation errors return translatable codes for en, es and zh-CN", async (t) => {
  let plane;
  t.after(() => plane?.server.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    store.save({ id: "101", name: "Local" }, "synthetic-session-101");
  } finally {
    store.close();
  }
  plane = await launch(directory);
  const saved = { id: "filter-0001", name: "Work", query: "", premiumOnly: false, filters: {} };
  for (const locale of ["en", "es", "zh-CN"]) {
    assert.equal((await plane.api("/api/preferences/language", {
      method: "POST", data: { locale },
    })).status, 204);
    /** @type {[string, { method?: string, data?: unknown }, number, string, Record<string, unknown>][]} */
    const cases = [
      ["/api/accounts/999/local", { method: "PATCH", data: { favorite: true } }, 404, "ACCOUNT_NOT_FOUND", {}],
      ["/api/accounts/101/local", { method: "PATCH", data: { favorite: "yes" } }, 400, "FAVORITE_STATE_INVALID", {}],
      ["/api/accounts/101/local", { method: "PATCH", data: {} }, 400, "LOCAL_CHANGES_REQUIRED", {}],
      ["/api/accounts/101/tags", { method: "POST", data: { tags: ["x".repeat(33)] } }, 400, "TAG_TOO_LONG", { max: 32 }],
      ["/api/accounts/101/tags", { method: "POST", data: { tags: Array.from({ length: 21 }, (_, index) => "t" + index) } },
        400, "TAGS_LIMIT", { limit: 20 }],
      ["/api/accounts/101/tags", { method: "POST", data: { tags: "vip" } }, 400, "TAGS_LIST_REQUIRED", {}],
      ["/api/accounts/101/favorite", { method: "POST", data: { favorite: "yes" } }, 400, "FAVORITE_STATE_INVALID", {}],
      ["/api/preferences/filters", { method: "PUT", data: { filters: "nope" } }, 400, "FILTERS_LIST_INVALID", {}],
      ["/api/preferences/filters", {
        method: "PUT",
        data: { filters: [{ ...saved, name: "x".repeat(41) }] },
      }, 400, "FILTER_NAME_INVALID", { max: 40 }],
      ["/api/preferences/filters", {
        method: "PUT",
        data: { filters: [saved, { ...saved, id: "filter-0002", name: "work" }] },
      }, 400, "FILTER_NAME_DUPLICATE", {}],
    ];
    for (const [path, options, status, code, params] of cases) {
      const response = await plane.api(path, options);
      assert.equal(response.status, status, `${locale}: ${path} ${code}`);
      assert.equal(response.body.code, code, `${locale}: ${path}`);
      assert.equal(response.body.error, code, `${locale}: ${path}`);
      assert.deepEqual(response.body.params, params, `${locale}: ${path}`);
      const tLocale = /** @type {any} */ (i18next.getFixedT(locale));
      const message = failureMessage(response.body, tLocale);
      assert.equal(message, tLocale(`errors.${code}`, params), `${locale}: ${path}`);
      assert.doesNotMatch(response.body.error, /[А-Яа-яЁё]/, `${locale}: ${path}`);
      assert.doesNotMatch(message, /[А-Яа-яЁё]/, `${locale}: ${path}`);
    }
  }
});
