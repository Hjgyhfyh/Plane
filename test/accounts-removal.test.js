import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

/**
 * @param {any} server
 * @param {string} path
 * @param {{method?: string, data?: unknown}} [options]
 */
function request(server, path, { method = "GET", data } = {}) {
  const port = server.address().port;
  const body = data === undefined ? undefined : JSON.stringify(data);
  const origin = `http://127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: "127.0.0.1", port, path: "/api/" + path, method, agent: false,
      headers: {
        Origin: origin,
        ...(body !== undefined && { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
      },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let parsed;
        if (res.statusCode !== 204 && text) {
          try { parsed = JSON.parse(text); } catch { parsed = undefined; }
        }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error(`Timed out: ${method} ${path}`)));
    req.once("error", reject);
    req.end(body);
  });
}

async function setup(t, accounts, { credentials = true } = {}) {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  let number = 0;
  if (credentials) {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
  }
  for (const { profile, session } of accounts) {
    store.save(profile, writeStringSession(session ?? fixtureSession(++number)));
  }
  let opened = 0;
  server = await startPlane({
    directory, assets: directory, port: 0, protectedStore: store,
    clientFactory: () => {
      opened++;
      assert.fail("This test must never open a Telegram client");
    },
  });
  return {
    directory, store, opened: () => opened,
    api: (path, options) => request(server, path, options),
  };
}

const inactive = (id, name) => ({
  profile: { id, name, sessionHealth: { state: "inactive", checkedAt: 1 } },
});
const active = (id, name) => ({
  profile: { id, name, sessionHealth: { state: "active", checkedAt: 1 } },
});

test("a restored profile without a Telegram session stays visible and can be edited and deleted locally", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  let store = openBackups(directory);
  store.save({ id: "101", name: "Profile only", notes: "ignored" }, writeStringSession(fixtureSession(1)));
  store.close();
  const db = new Database(join(directory, "accounts.sqlite"));
  try {
    db.prepare("DELETE FROM account_sessions WHERE account_id = ?").run("101");
  } finally {
    db.close();
  }
  store = openBackups(directory);
  server = await startPlane({
    directory, assets: directory, port: 0, protectedStore: store,
    clientFactory: () => assert.fail("A profile without a session must not open Telegram"),
  });
  const api = (path, options) => request(server, path, options);
  const listed = await api("accounts");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.length, 1);
  assert.equal(listed.body[0].sessionVersion, null);
  assert.equal(listed.body[0].sessionHealth.code, "SESSION_CHANGED_OR_MISSING");
  assert.equal((await api("accounts/101/notes", { method: "POST", data: { notes: "Restored memo" } })).status, 200);
  assert.equal((await api("accounts/101/local", { method: "PATCH", data: { favorite: true } })).status, 200);
  const deleted = await api("accounts/101", { method: "DELETE", data: { version: null } });
  assert.equal(deleted.status, 204);
  assert.deepEqual((await api("accounts")).body, []);
});

test("bulk inactive deletion removes only the confirmed composition and versions atomically", async (t) => {
  const env = await setup(t, [
    inactive("101", "Resumed meanwhile"),
    active("102", "Became inactive meanwhile"),
    inactive("103", "Replaced meanwhile"),
    inactive("104", "Disappeared meanwhile"),
    inactive("105", "Confirmed unchanged"),
  ]);
  const version = (id) => env.store.sessionEntry(id).version;
  const confirmed = ["101", "103", "104", "105"].map((id) => ({ id, version: version(id) }));

  // Changes that happen after the confirmation was shown but before Delete is pressed.
  env.store.updateProfile("101", version("101"), {}, { state: "active", checkedAt: 2 }, {});
  env.store.updateProfile("102", version("102"), {}, { state: "inactive", checkedAt: 2 }, {});
  env.store.save({ id: "103", name: "C replaced", sessionHealth: { state: "inactive", checkedAt: 2 } }, "replacement-session");
  env.store.remove("104");

  const response = await env.api("accounts/inactive", { method: "DELETE", data: { accounts: confirmed } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    removed: ["105"],
    skipped: [
      { id: "101", reason: "active" },
      { id: "103", reason: "changed" },
      { id: "104", reason: "changed" },
    ],
  });
  assert.equal(env.store.profile("101")?.name, "Resumed meanwhile");
  assert.equal(env.store.profile("102")?.name, "Became inactive meanwhile");
  assert.equal(env.store.profile("103")?.name, "C replaced");
  assert.equal(env.store.profile("105"), null);
  assert.equal(env.opened(), 0);

  // A missing or malformed confirmation must never trigger an unconfirmed cleanup.
  for (const data of [
    undefined,
    {},
    { accounts: [] },
    { accounts: [{ id: "102" }] },
    { accounts: [{ id: "102", version: version("102") }, { id: "102", version: version("102") }] },
  ]) {
    const rejected = await env.api("accounts/inactive", { method: "DELETE", data });
    assert.equal(rejected.status, 400);
  }
  assert.equal(env.store.profile("102")?.name, "Became inactive meanwhile");
});

test("single inactive deletion rejects re-activated and replaced sessions", async (t) => {
  const env = await setup(t, [inactive("101", "A"), inactive("102", "B"), inactive("103", "C")]);
  const version = (id) => env.store.sessionEntry(id).version;
  const [vA, vB, vC] = ["101", "102", "103"].map(version);

  // Quick delete on A was started, but A was replaced with a new session while the request was late.
  env.store.save({ id: "101", name: "A replaced", sessionHealth: { state: "inactive", checkedAt: 2 } }, "replacement-a");
  let response = await env.api("accounts/101/inactive", { method: "DELETE", data: { version: vA } });
  assert.equal(response.status, 409);
  assert.equal(env.store.profile("101")?.name, "A replaced");

  // C became active again after the confirmation snapshot.
  env.store.updateProfile("103", vC, {}, { state: "active", checkedAt: 2 }, {});
  response = await env.api("accounts/103/inactive", { method: "DELETE", data: { version: vC } });
  assert.equal(response.status, 409);
  assert.equal(env.store.profile("103")?.name, "C");

  // B is still inactive and unchanged: only it is removed.
  response = await env.api("accounts/102/inactive", { method: "DELETE", data: { version: vB } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { removed: ["102"] });
  assert.equal(env.store.profile("102"), null);

  // No version means no deletion.
  response = await env.api("accounts/101/inactive", { method: "DELETE" });
  assert.equal(response.status, 400);
  assert.equal(env.store.profile("101")?.name, "A replaced");
  assert.equal(env.opened(), 0);
});

test("single profile deletion is bound to the confirmed version", async (t) => {
  const env = await setup(t, [active("101", "A"), active("102", "B")]);
  const version = (id) => env.store.sessionEntry(id).version;
  const vA = version("101");

  // A confirmation was opened for A; meanwhile A was replaced and the selection moved to B.
  env.store.save({ id: "101", name: "A replacement", sessionHealth: { state: "active", checkedAt: 2 } }, "replacement-a");
  env.store.updateProfile("102", version("102"), { name: "B now selected" }, undefined, {});

  let response = await env.api("accounts/101", { method: "DELETE", data: { version: vA } });
  assert.equal(response.status, 409);
  assert.equal(env.store.profile("101")?.name, "A replacement");

  // A late response cannot delete the newly selected card B either.
  response = await env.api("accounts/102", { method: "DELETE", data: { version: vA } });
  assert.equal(response.status, 409);
  assert.equal(env.store.profile("102")?.name, "B now selected");

  response = await env.api("accounts/102", { method: "DELETE" });
  assert.equal(response.status, 400);
  assert.equal(env.store.profile("102")?.name, "B now selected");

  response = await env.api("accounts/101", { method: "DELETE", data: { version: version("101") } });
  assert.equal(response.status, 204);
  assert.equal(env.store.profile("101"), null);
  assert.equal(env.store.profile("102")?.name, "B now selected");
  assert.equal(env.opened(), 0);
});

test("confirmed bulk profile deletion skips replaced or missing records", async (t) => {
  const env = await setup(t, [active("101", "A"), active("102", "B"), active("103", "C")]);
  const version = (id) => env.store.sessionEntry(id).version;
  const confirmed = ["101", "102", "103"].map((id) => ({ id, version: version(id) }));

  env.store.save({ id: "101", name: "A replacement", sessionHealth: { state: "active", checkedAt: 2 } }, "replacement-a");
  env.store.remove("103");

  const response = await env.api("accounts", { method: "DELETE", data: { accounts: confirmed } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    removed: ["102"],
    skipped: [{ id: "101", reason: "changed" }, { id: "103", reason: "changed" }],
  });
  assert.equal(env.store.profile("101")?.name, "A replacement");
  assert.equal(env.store.profile("102"), null);
  assert.equal(env.store.profile("103"), null);

  const rejected = await env.api("accounts", { method: "DELETE" });
  assert.equal(rejected.status, 400);
  assert.equal(env.store.profile("101")?.name, "A replacement");
  assert.equal(env.opened(), 0);
});

test("local favorite and tag updates are local-only, unversioned and never contact Telegram", async (t) => {
  const env = await setup(t, [active("101", "A"), active("102", "B")]);

  let response = await env.api("accounts/101/local", {
    method: "PATCH", data: { favorite: true, tags: [" Работа ", "VIP", "VIP"] },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.profile.favorite, true);
  assert.deepEqual([...response.body.profile.tags].sort(), ["VIP", "Работа"].sort());

  response = await env.api("accounts/101/local", {
    method: "PATCH", data: { favorite: true, tags: ["Работа", "Семья"] },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.profile.favorite, true);
  assert.deepEqual(response.body.profile.tags, ["Работа", "Семья"]);

  // Local metadata does not depend on the session version: replacing the session keeps local edits working.
  const originalVersion = env.store.sessionEntry("101").version;
  env.store.save({ id: "101", name: "A refreshed", sessionHealth: { state: "active", checkedAt: 2 } }, "replacement-session");
  assert.notEqual(env.store.sessionEntry("101").version, originalVersion);
  response = await env.api("accounts/101/local", { method: "PATCH", data: { favorite: false } });
  assert.equal(response.status, 200);
  assert.equal(response.body.profile.favorite, false);
  assert.deepEqual(response.body.profile.tags, ["Работа", "Семья"]);
  assert.equal(response.body.profile.name, "A refreshed");

  // Another account is untouched, and the change survives reopening the local store.
  assert.equal(env.store.profile("102").favorite, false);
  assert.deepEqual(env.store.profile("102").tags, []);

  // Malformed input is rejected before touching the database; a failed combined update rolls back both fields.
  for (const data of [
    {},
    { favorite: "yes" },
    { tags: "Работа" },
    { tags: ["x".repeat(33)] },
    { tags: ["bad\u0001tag"] },
    { tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`) },
  ]) {
    const rejected = await env.api("accounts/101/local", { method: "PATCH", data });
    assert.equal(rejected.status, 400, JSON.stringify(data));
  }
  response = await env.api("accounts/101/local", {
    method: "PATCH", data: { favorite: true, tags: ["x".repeat(33)] },
  });
  assert.equal(response.status, 400);
  assert.equal(env.store.profile("101").favorite, false);
  assert.deepEqual(env.store.profile("101").tags, ["Работа", "Семья"]);

  // The canonical tag limit is 20 tags of up to 32 characters.
  const manyTags = Array.from({ length: 20 }, (_, index) => `tag-${index}`);
  response = await env.api("accounts/101/local", { method: "PATCH", data: { tags: manyTags } });
  assert.equal(response.status, 200);
  assert.equal(env.store.profile("101").tags.length, 20);
  response = await env.api("accounts/101/local", {
    method: "PATCH", data: { tags: [...manyTags, "tag-20"] },
  });
  assert.equal(response.status, 400);
  assert.equal(env.store.profile("101").tags.length, 20);
  assert.equal(env.opened(), 0);
});

test("local operations work before Telegram credentials are configured and never open a client", async (t) => {
  const env = await setup(t, [active("101", "Local only")], { credentials: false });
  const response = await env.api("accounts/101/local", {
    method: "PATCH", data: { favorite: true, tags: ["Локальный"] },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.profile.favorite, true);
  assert.deepEqual(response.body.profile.tags, ["Локальный"]);
  assert.equal((await env.api("accounts/refresh", { method: "POST", data: {} })).status, 503);
  assert.equal(env.opened(), 0);
});

test("confirmed bulk deletion rolls back every account when the local transaction fails", async (t) => {
  const env = await setup(t, [inactive("101", "A"), inactive("102", "B")]);
  const confirmed = ["101", "102"].map((id) => ({ id, version: env.store.sessionEntry(id).version }));
  const db = new Database(join(env.directory, "accounts.sqlite"));
  try {
    db.exec(`CREATE TRIGGER fixture_delete_failure BEFORE DELETE ON accounts WHEN old.id = '102'
      BEGIN SELECT RAISE(ABORT, 'fixture delete failure'); END`);
  } finally {
    db.close();
  }
  const response = await env.api("accounts/inactive", { method: "DELETE", data: { accounts: confirmed } });
  assert.ok(response.status >= 500, `unexpected status ${response.status}`);
  assert.equal(env.store.profile("101")?.name, "A");
  assert.equal(env.store.profile("102")?.name, "B");
  assert.equal(env.opened(), 0);
});
