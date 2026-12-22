import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { join } from "node:path";
import Database from "better-sqlite3";
import { tl } from "@mtcute/core";
import { readStringSession, writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { i18next, refreshResultDetail } from "../i18n.js";
import { loginHistoryWindow } from "../login-events.js";
import { schemaVersion } from "../migrations.js";
import { startPlane } from "../plane-server.js";
import { createTelegramQueue, floodWait, interrupted } from "../telegram-queue.js";
import { fixtureCredentials, fixtureSession, sessionFile, tdataFiles, temporaryDirectory } from "./fixtures.js";

/** @param {Uint8Array} bytes @returns {Blob} */
function blobOf(bytes) {
  return new Blob([/** @type {any} */ (bytes)]);
}

function databaseContents(directory) {
  const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all();
    return tables.map((table) =>
      JSON.stringify(db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all())).join("\n");
  } finally { db.close(); }
}

function schemaColumns(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all();
  return tables.flatMap((table) => db.pragma(`table_info("${table.replaceAll('"', '""')}")`).map(({ name }) => `${table}.${name}`));
}

function legacyHistoryDatabase(directory) {
  const db = new Database(join(directory, "accounts.sqlite"));
  try {
    db.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE telegram_credentials (id INTEGER PRIMARY KEY CHECK (id = 1), apiId INTEGER NOT NULL, apiHash TEXT NOT NULL);
      CREATE TABLE session_connections (key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE account_sessions (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        session TEXT NOT NULL, version TEXT NOT NULL
      );
      CREATE TABLE account_local (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        added_at INTEGER NOT NULL, favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
        notes TEXT NOT NULL DEFAULT '', premium_ends_on TEXT,
        premium_source TEXT CHECK (premium_source = 'manual' OR premium_source IS NULL)
      );
      CREATE INDEX account_local_order ON account_local(added_at DESC);
      CREATE TABLE tags (name TEXT NOT NULL PRIMARY KEY);
      CREATE TABLE account_tags (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        tag TEXT NOT NULL REFERENCES tags(name) ON DELETE CASCADE,
        PRIMARY KEY (account_id, tag)
      );
      CREATE INDEX account_tags_lookup ON account_tags(tag, account_id);
      CREATE TABLE account_state (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        health TEXT, freshness TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE network_pauses (
        scope TEXT NOT NULL PRIMARY KEY, code TEXT NOT NULL, retry_at INTEGER, resume_after INTEGER
      );
      CREATE TABLE app_settings (name TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = 3;
    `);
    db.prepare("INSERT INTO telegram_credentials (id, apiId, apiHash) VALUES (1, ?, ?)")
      .run(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    const addAccount = db.prepare("INSERT INTO accounts (id, profile, updated) VALUES (?, ?, 123)");
    const addLocal = db.prepare("INSERT INTO account_local (account_id, added_at) VALUES (?, 123)");
    const addSession = db.prepare("INSERT INTO account_sessions (account_id, session, version) VALUES (?, ?, ?)");
    const addState = db.prepare("INSERT INTO account_state (account_id, health) VALUES (?, ?)");
    for (const number of [1, 2]) {
      const id = String(100 + number);
      addAccount.run(id, JSON.stringify({ id, name: "Legacy " + id }));
      addLocal.run(id);
      addSession.run(id, writeStringSession(fixtureSession(number)), `legacy-version-${id}`);
      addState.run(id, JSON.stringify({ state: "active", checkedAt: 123 }));
    }
    db.prepare("INSERT INTO app_settings (name, value) VALUES (?, ?)").run("login-event-history",
      JSON.stringify([{ type: "login_code", receivedAt: 958_000 }, { type: "new_login", receivedAt: 950_000 }]));
    return schemaColumns(db);
  } finally { db.close(); }
}

/**
 * @param {import("node:http").Server} server
 * @param {string|undefined} desktopToken
 * @param {string} path
 * @param {{method?: string, data?: any, signal?: AbortSignal}} [options]
 */
async function requestApi(server, desktopToken, path, { method = "GET", data, signal } = {}) {
  const origin = "http://127.0.0.1:" + /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const json = data !== undefined && !(data instanceof FormData);
  const response = await fetch(origin + "/api/" + path, {
    method, signal,
    headers: { Origin: origin, ...(desktopToken && { "X-Plane-Desktop": desktopToken }),
      ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(data) : data,
  });
  return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
}

async function eventually(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await check();
    if (result) return result;
    await wait(10);
  }
  assert.fail("Timed out waiting for the synthetic operation");
}

/**
 * @param {string[]} calls
 * @param {(method: string, options: any, id: number, input?: any) => any} [intercept]
 */
function fakeTelegram(calls, intercept = () => undefined) {
  return () => {
    let session;
    calls.push("open");
    const client = {
      async importSession(value) { session = typeof value === "string" ? readStringSession(value) : value; },
      async exportSession() { return writeStringSession(session ?? fixtureSession()); },
      async destroy() { calls.push("close"); },
      withParams(options) {
        assert.equal(options.floodSleepThreshold, 0);
        assert.equal(options.maxRetryCount, 0);
        const id = session?.self?.userId ?? 100 + (session?.authKey[0] ?? 1);
        async function run(method, standard, input) {
          options.abortSignal.throwIfAborted();
          calls.push(method);
          const mocked = intercept(method, options, id, input);
          return mocked === undefined ? standard : mocked;
        }
        return {
          getMe: () => run("getMe", { id, firstName: "Checked " + id, raw: {}, isPremium: false }),
          call: ({ _ }) => run(_, _ === "account.getPassword" ? { hasPassword: false }
            : { balance: { _: "starsAmount", amount: "20", nanos: 1 } }),
          getHistory: (peer, params) => run("getHistory", [], { peer, params }),
          getMessages: (peer, ids) => run("getMessages", [], { peer, ids }),
          sendCode: () => run("sendCode", { phoneCodeHash: "fixture-code-hash", type: "app" }),
          signIn: () => run("signIn", {}),
          checkPassword: () => run("checkPassword", {}),
          downloadChunk: ({ abortSignal }) => {
            assert.equal(abortSignal, options.abortSignal);
            return run("photo", Buffer.from("synthetic image"));
          },
        };
      },
    };
    return client;
  };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {number} count
 * @param {any} clientFactory
 * @param {{desktopToken?: string}} [options]
 */
async function setup(t, count, clientFactory, { desktopToken } = {}) {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    for (let number = 1; number <= count; number++) {
      const id = String(100 + number);
      store.save({
        id, name: "Original " + id, twoFactor: true, sessionHealth: { state: "active", checkedAt: 123 },
      }, writeStringSession(fixtureSession(number)), { twoFactor: 123 });
    }
  } finally {
    store.close();
  }
  let clock = 1_000_000;
  const delays = [];
  async function launch() {
    server = await startPlane({
      directory, assets: directory, port: 0, clientFactory, desktopToken,
      queueOptions: {
        now: () => clock, jitter: () => 0,
        wait: async (ms, signal) => {
          signal.throwIfAborted();
          delays.push(ms);
          clock += ms;
        },
      },
    });
  }
  await launch();
  const api = (path, options) => requestApi(server, desktopToken, path, options);
  async function refresh(data = {}) {
    const response = await api("accounts/refresh", { method: "POST", data });
    assert.equal(response.status, 202);
    return response.body;
  }
  async function done(id) {
    return eventually(async () => {
      const { body } = await api("accounts/refresh/" + id);
      return body.done && body;
    });
  }
  return {
    directory, api, refresh, done, delays,
    now: () => clock,
    advance: (ms) => { clock += ms; },
    async restart() {
      await server.shutdown();
      await launch();
    },
  };
}

function serviceMessage(id, text, fields = {}) {
  return { raw: { _: "message", id, date: 958, message: text, peerId: { _: "peerUser", userId: 777000 }, ...fields } };
}

async function deleteAccount(plane, id) {
  const profile = (await plane.api("accounts")).body.find((row) => row.id === id);
  assert.ok(profile, `Account ${id} is missing`);
  return plane.api("accounts/" + id, { method: "DELETE", data: { version: profile.sessionVersion } });
}

test("only the selected recent event reveals a value, and history stores only times and event types", async (t) => {
  const calls = [];
  const code = serviceMessage(17, "Login code: 7305942. Synthetic message.");
  const notice = serviceMessage(16, "New login. Synthetic location.", { date: 950 });
  let detail = code;
  const plane = await setup(t, 2, fakeTelegram(calls, (method, _, id, input) => {
    if (method === "getHistory") {
      assert.equal(input.peer.userId, 777000);
      assert.equal(input.params.limit, 10);
      return id === 101 ? [code, notice, serviceMessage(15, "Login code: 67890", { out: true })] : [];
    }
    if (method === "getMessages") {
      assert.equal(id, 101);
      assert.deepEqual(input.ids, [17]);
      assert.equal(input.peer.userId, 777000);
      return [detail];
    }
  }), { desktopToken: "synthetic-desktop-token" });
  const read = () => plane.api("accounts/101/login-messages", { method: "POST" });
  const reveal = (account, id) => plane.api(`accounts/${account}/login-messages/reveal`, { method: "POST", data: { id } });
  const history = (account = 101) => plane.api(`accounts/${account}/login-history`);
  const setHistory = (account, enabled) => plane.api(`accounts/${account}/login-history`, {
    method: "POST", data: { enabled },
  });
  assert.equal((await reveal(101, 17)).status, 404);
  assert.deepEqual(calls, []);
  const listed = await read();
  assert.deepEqual(listed.body, { events: [
    { id: 17, type: "login_code", receivedAt: 958_000, canReveal: true },
    { id: 16, type: "new_login", receivedAt: 950_000, canReveal: false },
  ] });
  assert.deepEqual((await history(101)).body, { enabled: false, events: [] });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  assert.equal((await reveal(102, 17)).status, 404);
  assert.equal((await reveal(101, 16)).status, 404);
  assert.equal((await reveal(101, "17")).status, 400);
  assert.deepEqual(calls, ["open", "getHistory", "close"]);
  assert.deepEqual((await reveal(101, 17)).body, { code: "7305942" });
  detail = serviceMessage(17, "Login code: 67890", { fromId: { _: "peerUser", userId: 12 } });
  assert.equal((await reveal(101, 17)).body.code, "LOGIN_EVENT_UNAVAILABLE");
  assert.equal((await setHistory(101, "true")).status, 400);
  assert.deepEqual((await setHistory(101, true)).body, { enabled: true, events: [] });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  await read();
  await read();
  await plane.restart();
  assert.equal((await reveal(101, 17)).status, 404);
  assert.deepEqual((await history(101)).body, { enabled: true, events: [
    { type: "login_code", receivedAt: 958_000 }, { type: "new_login", receivedAt: 950_000 },
  ] });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  assert.doesNotMatch(databaseContents(plane.directory), /7305942|Synthetic message/);
  plane.advance(loginHistoryWindow);
  assert.deepEqual((await history(101)).body, { enabled: true, events: [] });
  assert.deepEqual((await setHistory(101, false)).body, { enabled: false, events: [] });
  assert.deepEqual((await history(101)).body, { enabled: false, events: [] });
  assert.deepEqual((await setHistory(101, true)).body, { enabled: true, events: [] });
});

test("keeps per-account history settings and records isolated when event times and types match", async (t) => {
  const calls = [];
  const plane = await setup(t, 2, fakeTelegram(calls, (method, _, id) => {
    if (method !== "getHistory") return;
    return id === 101
      ? [
        serviceMessage(17, "Login code: 86420. Synthetic private message.", { date: 958 }),
        serviceMessage(16, "New login. Synthetic.", { date: 950 }),
      ]
      : [
        serviceMessage(27, "Login code: 86421. Other private message.", { date: 958 }),
        serviceMessage(26, "New login. Other account.", { date: 950 }),
      ];
  }), { desktopToken: "synthetic-desktop-token" });
  const history = (id) => plane.api(`accounts/${id}/login-history`);
  const setHistory = (id, enabled) => plane.api(`accounts/${id}/login-history`, {
    method: "POST", data: { enabled },
  });
  const read = (id) => plane.api(`accounts/${id}/login-messages`, { method: "POST" });
  const events = [
    { type: "login_code", receivedAt: 958_000 }, { type: "new_login", receivedAt: 950_000 },
  ];
  assert.deepEqual((await history(101)).body, { enabled: false, events: [] });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  assert.deepEqual((await setHistory(101, true)).body, { enabled: true, events: [] });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  assert.equal((await read(101)).status, 200);
  assert.equal((await read(102)).status, 200);
  assert.deepEqual((await history(101)).body, { enabled: true, events });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  assert.deepEqual((await setHistory(102, true)).body, { enabled: true, events: [] });
  assert.equal((await read(102)).status, 200);
  assert.deepEqual((await history(101)).body, { enabled: true, events });
  assert.deepEqual((await history(102)).body, { enabled: true, events });
  assert.deepEqual((await setHistory(102, false)).body, { enabled: false, events: [] });
  assert.deepEqual((await history(102)).body, { enabled: false, events: [] });
  assert.deepEqual((await history(101)).body, { enabled: true, events });
  assert.deepEqual((await setHistory(102, true)).body, { enabled: true, events: [] });
  assert.doesNotMatch(databaseContents(plane.directory),
    /86420|86421|Synthetic private message|Other private message/);
});

test("deleting accounts explicitly or through inactive cleanup removes their history", async (t) => {
  const calls = [];
  let revoked = false;
  const plane = await setup(t, 3, fakeTelegram(calls, (method) => {
    if (method !== "getHistory") return;
    if (revoked) throw new tl.RpcError(401, "SESSION_REVOKED");
    return [serviceMessage(17, "Login code: 86420. Synthetic.")];
  }), { desktopToken: "synthetic-desktop-token" });
  const history = (id) => plane.api(`accounts/${id}/login-history`);
  const setHistory = (id, enabled) => plane.api(`accounts/${id}/login-history`, {
    method: "POST", data: { enabled },
  });
  const read = (id) => plane.api(`accounts/${id}/login-messages`, { method: "POST" });
  for (const id of ["101", "102", "103"]) {
    assert.deepEqual((await setHistory(id, true)).body, { enabled: true, events: [] });
    assert.equal((await read(id)).status, 200);
    assert.deepEqual((await history(id)).body, {
      enabled: true, events: [{ type: "login_code", receivedAt: 958_000 }],
    });
  }
  const versions = Object.fromEntries((await plane.api("accounts")).body.map(({ id, sessionVersion }) => [id, sessionVersion]));
  assert.ok(versions["101"] && versions["102"] && versions["103"]);
  assert.equal((await plane.api("accounts/101", { method: "DELETE", data: { version: versions["101"] } })).status, 204);
  assert.equal((await history(101)).status, 404);
  revoked = true;
  assert.equal((await read("102")).status, 401);
  assert.equal((await read("103")).status, 401);
  revoked = false;
  assert.deepEqual((await plane.api("accounts/102/inactive", { method: "DELETE", data: { version: versions["102"] } })).body,
    { removed: ["102"] });
  assert.deepEqual((await plane.api("accounts/inactive", {
    method: "DELETE", data: { accounts: [{ id: "103", version: versions["103"] }] },
  })).body, { removed: ["103"], skipped: [] });
  for (const [id, number] of /** @type {[string, number][]} */ ([["101", 1], ["102", 2], ["103", 3]])) {
    const form = new FormData();
    form.append("session", blobOf(sessionFile({ number }).buffer), `fixture-${number}.session`);
    const imported = await plane.api("import/session", { method: "POST", data: form });
    assert.equal(imported.status, 200, `${id}: ${JSON.stringify(imported.body)}`);
    assert.deepEqual(imported.body.profiles.map((profile) => profile.id), [id]);
    assert.deepEqual((await history(id)).body, { enabled: false, events: [] });
    assert.deepEqual((await setHistory(id, true)).body, { enabled: true, events: [] });
  }
});

test("migrates schema 3 global history to the current schema without assigning old events or adding secret fields", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const beforeColumns = legacyHistoryDatabase(directory);
  assert.ok(schemaVersion >= 4);
  const calls = [];
  const desktopToken = "synthetic-desktop-token";
  server = await startPlane({
    directory, assets: directory, port: 0, desktopToken,
    clientFactory: fakeTelegram(calls), queueOptions: { now: () => 1_000_000 },
  });
  const api = (path, options) => requestApi(server, desktopToken, path, options);
  for (const id of ["101", "102"]) {
    assert.deepEqual((await api(`accounts/${id}/login-history`)).body, { enabled: true, events: [] });
  }
  const form = new FormData();
  form.append("session", blobOf(sessionFile({ number: 3 }).buffer), "fixture-3.session");
  const imported = await api("import/session", { method: "POST", data: form });
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body.profiles.map((profile) => profile.id), ["103"]);
  assert.deepEqual((await api("accounts/103/login-history")).body, { enabled: false, events: [] });
  assert.deepEqual((await api("accounts/103/login-history", {
    method: "POST", data: { enabled: true },
  })).body, { enabled: true, events: [] });
  await server.shutdown();
  server = undefined;
  const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    assert.equal(db.pragma("user_version", { simple: true }), schemaVersion);
    const added = schemaColumns(db).filter((column) => !beforeColumns.includes(column));
    assert.deepEqual(added.filter((column) =>
      /code|secret|token|password|message|text|content|session|auth|hash|phone/i.test(column)), []);
    assert.doesNotMatch(databaseContents(directory), /login_code|new_login/);
  } finally { db.close(); }
});

test("a failed reveal with FLOOD_WAIT pauses every later login read without opening a client", async (t) => {
  const calls = [];
  let flood = false;
  const message = serviceMessage(17, "Login code: 7305942. Synthetic message.");
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getHistory") return [message];
    if (method === "getMessages") {
      if (flood) throw new tl.RpcError(420, "FLOOD_WAIT_100");
      return [message];
    }
  }), { desktopToken: "synthetic-desktop-token" });
  const read = () => plane.api("accounts/101/login-messages", { method: "POST" });
  const reveal = () => plane.api("accounts/101/login-messages/reveal", { method: "POST", data: { id: 17 } });
  assert.equal((await read()).status, 200);
  flood = true;
  const paused = await reveal();
  assert.equal(paused.status, 429);
  assert.equal(paused.body.retryAt, 1_100_000);
  const before = [...calls];
  const next = await read();
  assert.equal(next.status, 429);
  assert.equal(next.body.retryAt, 1_100_000);
  assert.deepEqual(calls, before);
});

test("entered 2FA passwords and tdata passcodes are never persisted in the database", async (t) => {
  let needPassword = true;
  const calls = [];
  const plane = await setup(t, 0, fakeTelegram(calls, (method) => {
    if (method === "signIn" && needPassword) {
      needPassword = false;
      throw new tl.RpcError(401, "SESSION_PASSWORD_NEEDED");
    }
  }));
  const firstCode = "synthetic-sign-in-code-778899";
  const twoFactor = "synthetic-two-factor-password-445566";
  const { body: flow } = await plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } });
  const codeStep = await plane.api("phone/verify", { method: "POST", data: { id: flow.id, value: firstCode } });
  assert.deepEqual(codeStep.body, { id: flow.id, stage: "password" });
  const verified = await plane.api("phone/verify", { method: "POST", data: { id: flow.id, value: twoFactor } });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.profiles[0].id, "101");

  const passcode = "synthetic-tdata-passcode-112233";
  const files = await tdataFiles(passcode, [fixtureSession(2)]);
  const form = new FormData();
  for (const file of files) form.append("files", new Blob([file.buffer]), file.originalname);
  form.append("passcode", passcode);
  const imported = await plane.api("import/backups", { method: "POST", data: form });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.deepEqual(imported.body.profiles.map(({ id }) => id), ["102"]);

  const dump = databaseContents(plane.directory);
  for (const secret of [firstCode, twoFactor, passcode]) assert.equal(dump.includes(secret), false);
});

test("browser mode returns metadata only, and the login poll stops at its first network error", async (t) => {
  const calls = [];
  let offline = false;
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getHistory") {
      if (offline) throw new Error("ETIMEDOUT synthetic-private-text-12345");
      return [serviceMessage(17, "Login code: 12345")];
    }
  }));
  const post = (part = "", data) => plane.api("accounts/101/login-messages" + part, { method: "POST", data });
  assert.deepEqual((await post()).body, { events: [{ id: 17, type: "login_code", receivedAt: 958_000, canReveal: false }] });
  assert.equal((await post("/reveal", { id: 17 })).status, 403);
  assert.equal((await plane.api("accounts/101/login-history", { method: "POST", data: { enabled: true } })).status, 403);
  calls.length = 0;
  offline = true;
  const error = await post();
  assert.equal(error.status, 502);
  assert.equal(error.body.code, "NETWORK_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(error), /synthetic-private-text|12345/);
  assert.deepEqual(calls, ["open", "getHistory", "close"]);
});

test("closing a login poll cancels its SDK read and a flood in a new poll stops further work", async (t) => {
  const calls = [];
  let aborted = false;
  let flood = false;
  const plane = await setup(t, 1, fakeTelegram(calls, (method, options) => {
    if (method === "getHistory") {
      if (flood) throw new tl.RpcError(420, "FLOOD_WAIT_100");
      return new Promise((_, reject) => {
        options.abortSignal.addEventListener("abort", () => {
          aborted = true;
          reject(options.abortSignal.reason);
        }, { once: true });
      });
    }
  }), { desktopToken: "synthetic-desktop-token" });
  const controller = new AbortController();
  const read = (signal) => plane.api("accounts/101/login-messages", { method: "POST", signal });
  const pending = read(controller.signal);
  const ended = assert.rejects(pending, { name: "AbortError" });
  await eventually(() => calls.includes("getHistory"));
  controller.abort();
  await ended;
  await eventually(() => aborted && calls.includes("close"));
  flood = true;
  const paused = await read();
  assert.equal(paused.status, 429);
  assert.equal(paused.body.retryAt, 1_100_000);
  const before = [...calls];
  assert.equal((await read()).status, 429);
  assert.deepEqual(calls, before);
});

test("a FLOOD_WAIT during getProfile stops the batch, preserves the known profile and survives restart", async (t) => {
  const calls = [];
  let blocked = true;
  const plane = await setup(t, 2, fakeTelegram(calls, (method) => {
    if (method === "getMe" && blocked) throw new tl.RpcError(420, "FLOOD_WAIT_60");
  }));
  const job = await plane.refresh({ ids: ["102", "101"], fields: ["profile"] });
  const { results } = await plane.done(job.id);
  const failed = results.find(({ state }) => state === "failed");
  assert.equal(failed.id, "102");
  assert.equal(failed.code, "FLOOD_WAIT");
  assert.equal(failed.retryAt, 1_060_000);
  assert.deepEqual(results.filter(({ state }) => state === "skipped").map(({ id, state }) => [id, state]), [["101", "skipped"]]);
  assert.deepEqual(calls, ["open", "getMe", "close"]);
  const rows = (await plane.api("accounts")).body;
  const profile = rows.find(({ id }) => id === "102");
  assert.equal(profile.name, "Original 102");
  assert.equal(profile.twoFactor, true);
  assert.equal(profile.sessionHealth.state, "unknown");
  assert.equal(profile.sessionHealth.code, "FLOOD_WAIT");
  assert.equal(profile.sessionHealth.lastSuccessAt, 123);
  assert.equal(rows.find(({ id }) => id === "101").name, "Original 101");

  blocked = false;
  await plane.restart();
  assert.equal((await plane.api("config")).body.pause.retryAt, 1_060_000);
  assert.equal((await plane.api("accounts/101/login-messages", { method: "POST" })).status, 429);
  plane.advance(60_000);
  const next = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  assert.equal((await plane.done(next.id)).results[0].state, "updated");
});

test("idle catalogue reads are local and an auxiliary FLOOD_WAIT preserves 2FA and pauses every network path after restart", async (t) => {
  const calls = [];
  let blocked = true;
  const plane = await setup(t, 3, fakeTelegram(calls, (method) => {
    if (method === "account.getPassword" && blocked) throw new tl.RpcError(420, "FLOOD_WAIT_900");
  }));
  for (const path of ["config", "accounts", "accounts/health", "accounts/101/premium", "accounts/102/premium"]) {
    assert.equal((await plane.api(path)).status, 200);
  }
  assert.deepEqual(calls, []);
  const job = await plane.refresh({ ids: ["101", "102", "103"] });
  const result = await plane.done(job.id);
  assert.equal(result.results[0].state, "partial");
  assert.equal(result.results[0].code, "FLOOD_WAIT");
  assert.equal(result.results[0].retryAt, 1_900_000);
  assert.equal(result.results[0].lastSuccessAt, 1_000_000);
  assert.deepEqual(result.results.slice(1).map(({ state }) => state), ["skipped", "skipped"]);
  const rows = (await plane.api("accounts")).body;
  const profile = rows.find(({ id }) => id === result.results[0].id);
  assert.equal(profile.twoFactor, true);
  assert.equal(profile.freshness.twoFactor, 123);
  assert.deepEqual(calls, ["open", "getMe", "account.getPassword", "close"]);
  await plane.restart();
  assert.equal((await plane.api("config")).body.pause.retryAt, 1_900_000);
  const reset = await plane.api("telegram/pause/acknowledge", { method: "POST", data: { confirm: true } });
  assert.equal(reset.status, 429);
  assert.equal(reset.body.retryAt, 1_900_000);
  const codes = await plane.api("accounts/101/login-messages", { method: "POST" });
  assert.equal(codes.status, 429);
  assert.equal(codes.body.retryAt, 1_900_000);
  assert.equal((await plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } })).status, 429);
  const form = new FormData();
  form.append("session", blobOf(sessionFile().buffer), "fixture.session");
  assert.equal((await plane.api("import/session", { method: "POST", data: form })).status, 429);
  assert.deepEqual(calls, ["open", "getMe", "account.getPassword", "close"]);

  blocked = false;
  plane.advance(900_000);
  const next = await plane.refresh({ ids: [profile.id], fields: ["twoFactor", "stars"] });
  assert.equal((await plane.done(next.id)).results[0].state, "updated");
  const updated = (await plane.api("accounts")).body.find(({ id }) => id === profile.id);
  assert.equal(updated.twoFactor, false);
  assert.deepEqual(updated.stars, { amount: "20", nanos: 1 });
});

test("does not merge a refresh batch after an account session version changes", async (t) => {
  const calls = [];
  let release;
  const plane = await setup(t, 1, fakeTelegram(calls, (method, _, id) => {
    if (method === "getMe" && id === 101 && !release) {
      return new Promise((resolve) => {
        release = () => resolve({ id: 101, firstName: "Old version", raw: {} });
      });
    }
  }));
  const job = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  try {
    await eventually(() => release);
    const db = new Database(join(plane.directory, "accounts.sqlite"));
    try {
      db.prepare("UPDATE account_sessions SET version = 'synthetic-version-2' WHERE account_id = ?").run("101");
    } finally { db.close(); }
    const conflict = await plane.api("accounts/refresh", {
      method: "POST", data: { ids: ["101"], fields: ["profile"] },
    });
    assert.equal(conflict.status, 409);
    assert.notEqual(conflict.body.id, job.id);
  } finally { release?.(); }
  const first = await plane.done(job.id);
  assert.equal(first.results[0].code, "SESSION_CHANGED");
  const retry = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  assert.notEqual(retry.id, job.id);
  const second = await plane.done(retry.id);
  assert.equal(second.results[0].state, "updated");
  assert.equal((await plane.api("accounts")).body.find(({ id }) => id === "101").name, "Checked 101");
});

test("does not merge refresh-all when an account is added while the batch is active", async (t) => {
  const calls = [];
  let release;
  const plane = await setup(t, 1, fakeTelegram(calls, (method, _, id) => {
    if (method === "getMe" && id === 101 && !release) {
      return new Promise((resolve) => {
        release = () => resolve({ id: 101, firstName: "First", raw: {} });
      });
    }
  }));
  const job = await plane.refresh({});
  assert.equal(job.total, 1);
  try {
    await eventually(() => release);
    const store = openBackups(plane.directory);
    try {
      store.save({
        id: "102", name: "Added meanwhile", twoFactor: true, sessionHealth: { state: "active", checkedAt: 123 },
      }, writeStringSession(fixtureSession(2)), { twoFactor: 123 });
    } finally { store.close(); }
    const conflict = await plane.api("accounts/refresh", { method: "POST", data: {} });
    assert.equal(conflict.status, 409);
    assert.notEqual(conflict.body.id, job.id);
  } finally { release?.(); }
  const first = await plane.done(job.id);
  assert.equal(first.total, 1);
  assert.deepEqual(first.results.map(({ id, state }) => [id, state]), [["101", "updated"]]);
  const retry = await plane.refresh({});
  assert.notEqual(retry.id, job.id);
  assert.equal(retry.total, 2);
  const second = await plane.done(retry.id);
  assert.deepEqual(second.results.map(({ id, state }) => [id, state]).sort(),
    [["101", "updated"], ["102", "updated"]]);
});

test("a Premium flood wait uses the FLOOD_PREMIUM_WAIT code and skips further refreshes", async (t) => {
  const calls = [];
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getMe") throw new tl.RpcError(420, "FLOOD_PREMIUM_WAIT_30");
  }));
  const job = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  const first = (await plane.done(job.id)).results[0];
  assert.equal(first.state, "failed");
  assert.equal(first.code, "FLOOD_PREMIUM_WAIT");
  assert.equal(first.retryAt, plane.now() + 30_000);
  const paused = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  const skipped = (await plane.done(paused.id)).results[0];
  assert.equal(skipped.state, "skipped");
  assert.equal(skipped.code, "FLOOD_PREMIUM_WAIT");
  assert.equal(skipped.reason, "FLOOD_PREMIUM_WAIT");
  assert.equal(calls.filter((method) => method === "getMe").length, 1);
});

test("deduplicates batches and aborts active SDK work when the account is deleted", async (t) => {
  const calls = [];
  let sdkSignal;
  let resolveMe;
  const pending = new Promise((resolve) => { resolveMe = resolve; });
  const plane = await setup(t, 2, fakeTelegram(calls, (method, options) => {
    if (method === "getMe") {
      sdkSignal = options.abortSignal;
      return pending;
    }
  }));
  const job = await plane.refresh({ ids: ["101", "102"], fields: ["profile"] });
  const copy = await plane.refresh({ ids: ["102", "101"], fields: ["profile"] });
  assert.equal(job.id, copy.id);
  await eventually(() => sdkSignal);
  const current = (await plane.api("accounts/refresh/" + job.id)).body.current;
  assert.equal((await deleteAccount(plane, current.id)).status, 204);
  await plane.api("accounts/refresh/" + job.id, { method: "DELETE" });
  assert.equal(sdkSignal.aborted, true);
  resolveMe({ id: Number(current.id), firstName: "Late result", raw: {} });
  const result = await plane.done(job.id);
  assert.equal(result.results.every(({ state }) => state === "skipped"), true);
  assert.deepEqual((await plane.api("accounts")).body.map(({ id }) => id), [current.id === "101" ? "102" : "101"]);
  await eventually(() => calls.includes("close"));
  assert.deepEqual(calls, ["open", "getMe", "close"]);
});

test("stops a group after three transient failures with bounded retries", async (t) => {
  const calls = [];
  const plane = await setup(t, 4, fakeTelegram(calls, (method) => {
    if (method === "getMe") throw new tl.RpcError(500, "INTERNAL");
  }));
  const job = await plane.refresh({ fields: ["profile"] });
  const { results } = await plane.done(job.id);
  assert.deepEqual(results.map(({ state }) => state), ["failed", "failed", "failed", "skipped"]);
  assert.equal(calls.filter((method) => method === "getMe").length, 9);
  assert.deepEqual(plane.delays, [5_000, 15_000, 3_500, 5_000, 15_000, 3_500, 5_000, 15_000]);
  assert.equal((await plane.api("accounts/health")).body.filter(({ health }) => health.state === "unknown").length, 3);
});

test("refreshes stale fields only and refuses an unexpected Telegram ID", async (t) => {
  const calls = [];
  let mismatch = false;
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getMe" && mismatch) return { id: 987, firstName: "Wrong ID", raw: {} };
  }));
  const stale = await plane.refresh({ ids: ["101"], fields: ["stars", "twoFactor"], stale: true });
  const updated = (await plane.done(stale.id)).results[0];
  assert.equal(updated.state, "updated");
  assert.equal("code" in updated, false);
  assert.equal("reason" in updated, false);
  assert.equal(refreshResultDetail(updated.code, updated.reason, i18next.getFixedT("en")), "");
  assert.deepEqual(calls, ["open", "getMe", "payments.getStarsStatus", "close"]);
  const fresh = await plane.refresh({ ids: ["101"], fields: ["stars", "twoFactor"], stale: true });
  assert.equal((await plane.done(fresh.id)).results[0].code, "FRESH");
  mismatch = true;
  const forced = await plane.refresh({ ids: ["101"], fields: ["twoFactor"] });
  const [result] = (await plane.done(forced.id)).results;
  assert.equal(result.code, "PROFILE_MISMATCH");
  assert.equal(result.lastSuccessAt, 1_000_000);
  const [profile] = (await plane.api("accounts")).body;
  assert.equal(profile.name, "Checked 101");
  assert.equal(profile.twoFactor, true);
});

test("blocks a duplicated session key, keeps its account and still checks other keys", async (t) => {
  const calls = [];
  const plane = await setup(t, 2, fakeTelegram(calls, (method, _, id) => {
    if (method === "getMe" && id === 101) throw new tl.RpcError(406, "AUTH_KEY_DUPLICATED");
  }));
  const job = await plane.refresh({ fields: ["profile"] });
  const results = (await plane.done(job.id)).results;
  assert.equal(results.find(({ id }) => id === "101").code, "AUTH_KEY_DUPLICATED");
  assert.equal(results.find(({ id }) => id === "102").state, "updated");
  await plane.restart();
  const before = [...calls];
  assert.equal((await plane.api("accounts/101/login-messages", { method: "POST" })).status, 401);
  assert.deepEqual(calls, before);
  assert.equal((await plane.api("accounts")).body.find(({ id }) => id === "101").sessionHealth.state, "inactive");
});

test("reimport and phone login use the same dispatcher without losing the account", async (t) => {
  const calls = [];
  const plane = await setup(t, 1, fakeTelegram(calls));
  const importFile = () => {
    const form = new FormData();
    form.append("session", blobOf(sessionFile().buffer), "fixture.session");
    return plane.api("import/session", { method: "POST", data: form });
  };
  const first = await importFile();
  assert.equal(first.status, 200);
  const reimport = await importFile();
  assert.equal(reimport.status, 200);
  assert.equal(reimport.body.profiles[0].addedAt, first.body.profiles[0].addedAt);
  const { body: login } = await plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } });
  assert.equal(login.stage, "code");
  const verified = await plane.api("phone/verify", { method: "POST", data: { id: login.id, value: "00000" } });
  assert.equal(verified.status, 200);
  assert.deepEqual((await plane.api("accounts")).body.map(({ id }) => id), ["101"]);
  assert.equal(calls.filter((call) => call === "open").length, calls.filter((call) => call === "close").length);
});

test("does not restore a deleted account when a repeating import finishes late", async (t) => {
  const calls = [];
  let release;
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getMe") return new Promise((resolve) => {
      release = () => resolve({ id: 101, firstName: "Late import", raw: {} });
    });
  }));
  const form = new FormData();
  form.append("session", blobOf(sessionFile().buffer), "fixture.session");
  const pending = plane.api("import/session", { method: "POST", data: form });
  try {
    await eventually(() => release);
    assert.equal((await deleteAccount(plane, "101")).status, 204);
  } finally {
    release?.();
  }
  const result = await pending;
  assert.deepEqual((await plane.api("accounts")).body, []);
  assert.equal(result.status, 409);
  assert.equal(result.body.code, "SESSION_CHANGED");
});

test("omits an already saved profile deleted while another file in the import is pending", async (t) => {
  const calls = [];
  let release;
  const plane = await setup(t, 0, fakeTelegram(calls, (method, _, id) => {
    if (method === "getMe" && id === 102) return new Promise((resolve) => {
      release = () => resolve({ id, firstName: "Other profile", raw: {} });
    });
  }));
  const form = new FormData();
  for (const number of [1, 2]) {
    form.append("files", blobOf(sessionFile({ number }).buffer), `fixture-${number}.session`);
  }
  const pending = plane.api("import/backups", { method: "POST", data: form });
  try {
    await eventually(() => release);
    assert.deepEqual((await plane.api("accounts")).body.map(({ id }) => id), ["101"]);
    assert.equal((await deleteAccount(plane, "101")).status, 204);
  } finally {
    release?.();
  }
  const { status, body } = await pending;
  assert.equal(status, 200);
  assert.equal(body.skipped, 1);
  assert.deepEqual(body.profiles.map(({ id }) => id), ["102"]);
});

test("does not restore a deleted account when phone verification finishes late", async (t) => {
  const calls = [];
  let release;
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getMe") return new Promise((resolve) => {
      release = () => resolve({ id: 101, firstName: "Late sign-in", raw: {} });
    });
  }));
  const { body: login } = await plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } });
  assert.equal(login.stage, "code");
  const pending = plane.api("phone/verify", { method: "POST", data: { id: login.id, value: "00000" } });
  try {
    await eventually(() => release);
    assert.equal((await deleteAccount(plane, "101")).status, 204);
  } finally {
    release?.();
  }
  const result = await pending;
  assert.deepEqual((await plane.api("accounts")).body, []);
  assert.equal(result.status, 409);
  assert.equal(result.body.code, "SESSION_CHANGED");
});

test("sign-in uses the account versions from when the user requested the code", async (t) => {
  const calls = [];
  const plane = await setup(t, 1, fakeTelegram(calls));
  const login = () => plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } });
  const verify = (id) => plane.api("phone/verify", { method: "POST", data: { id, value: "00000" } });
  const { body: first } = await login();
  assert.equal((await deleteAccount(plane, "101")).status, 204);
  assert.equal((await verify(first.id)).body.code, "SESSION_CHANGED");
  assert.deepEqual((await plane.api("accounts")).body, []);
  const { body: second } = await login();
  assert.equal((await verify(second.id)).status, 200);
  assert.deepEqual((await plane.api("accounts")).body.map(({ id }) => id), ["101"]);
});

test("stops a five-account import after three network failures and nine attempts", async (t) => {
  const calls = [];
  const plane = await setup(t, 0, fakeTelegram(calls, (method) => {
    if (method === "getMe") throw new tl.RpcError(500, "INTERNAL");
  }));
  const form = new FormData();
  for (let number = 1; number <= 5; number++) {
    form.append("files", blobOf(sessionFile({ number }).buffer), `fixture-${number}.session`);
  }
  const result = await plane.api("import/backups", { method: "POST", data: form });
  assert.equal(result.status, 502);
  assert.equal(calls.filter((method) => method === "getMe").length, 9);
  assert.equal(calls.filter((method) => method === "open").length, 3);
  assert.equal(result.body.code, "GROUP_UNAVAILABLE");
});

test("keeps partial imports and counts an account with exhausted optional reads once", async (t) => {
  const calls = [];
  const plane = await setup(t, 0, fakeTelegram(calls, (method) => {
    if (method === "account.getPassword" || method === "payments.getStarsStatus") {
      throw new tl.RpcError(500, "INTERNAL");
    }
  }));
  const form = new FormData();
  for (let number = 1; number <= 5; number++) {
    form.append("files", blobOf(sessionFile({ number }).buffer), `fixture-${number}.session`);
  }
  const { status, body } = await plane.api("import/backups", { method: "POST", data: form });
  assert.equal(status, 200);
  assert.equal(body.code, "GROUP_UNAVAILABLE");
  assert.equal(body.profiles.length, 3);
  assert.equal(body.skipped, 2);
  assert.equal(calls.filter((method) => method === "getMe").length, 3);
});

test("an unknown Telegram wait survives restart and can only be cleared by hand after the cooldown", async (t) => {
  const calls = [];
  let blocked = true;
  const plane = await setup(t, 1, fakeTelegram(calls, (method) => {
    if (method === "getMe" && blocked) throw new tl.RpcError(420, "FLOOD_WAIT");
  }));
  const job = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  assert.equal((await plane.done(job.id)).results[0].code, "FLOOD_WAIT_UNKNOWN");
  const before = [...calls];
  const resumeAfter = plane.now() + 60 * 60_000;
  await plane.restart();
  const { pause } = (await plane.api("config")).body;
  assert.equal(pause.retryAt, null);
  assert.equal(pause.resumeAfter, resumeAfter);
  const acknowledge = (confirm = true) => plane.api("telegram/pause/acknowledge", { method: "POST", data: { confirm } });
  assert.equal((await acknowledge()).status, 429);

  plane.advance(60 * 60_000);
  const skipped = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  assert.equal((await plane.done(skipped.id)).results[0].code, "FLOOD_WAIT_UNKNOWN");
  assert.equal((await acknowledge(false)).status, 400);
  assert.deepEqual(calls, before);
  assert.equal((await acknowledge()).status, 200);
  assert.equal((await plane.api("config")).body.pause, null);
  assert.deepEqual(calls, before);

  blocked = false;
  const resumed = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  assert.equal((await plane.done(resumed.id)).results[0].state, "updated");
});

test("manual acknowledgement waits for a paused operation to close its client", async (t) => {
  const calls = [];
  let release;
  const createClient = fakeTelegram(calls, (method) => {
    if (method === "getMe") throw new tl.RpcError(420, "FLOOD_WAIT");
  });
  const plane = await setup(t, 1, () => {
    const client = createClient();
    const destroy = client.destroy;
    client.destroy = async () => {
      await destroy();
      await new Promise((resolve) => { release = resolve; });
    };
    return client;
  });
  const job = await plane.refresh({ ids: ["101"], fields: ["profile"] });
  const acknowledge = () => plane.api("telegram/pause/acknowledge", { method: "POST", data: { confirm: true } });
  try {
    await eventually(() => release);
    plane.advance(60 * 60_000);
    assert.equal((await acknowledge()).status, 409);
    assert.equal((await plane.api("config")).body.pause.code, "FLOOD_WAIT_UNKNOWN");
  } finally {
    release?.();
  }
  await plane.done(job.id);
  assert.equal((await acknowledge()).status, 200);
  assert.deepEqual(calls, ["open", "getMe", "close"]);
});

test("rejects malformed refresh selectors without coercing them or opening clients", async (t) => {
  const calls = [];
  const plane = await setup(t, 1, fakeTelegram(calls));
  for (const data of [{ ids: [{ toString: 1 }] }, { fields: [["stars"]] }, []]) {
    assert.equal((await plane.api("accounts/refresh", { method: "POST", data })).status, 400);
  }
  assert.deepEqual(calls, []);
});

test("renews leases past 120 seconds and releases only the owner's lock", async (t) => {
  const directory = await temporaryDirectory(t);
  const first = openBackups(directory);
  const second = openBackups(directory);
  try {
    assert.equal(first.acquireConnection("fixture", "owner-1", 0), true);
    assert.equal(first.renewConnection("fixture", "owner-1", 90_000), true);
    assert.equal(second.acquireConnection("fixture", "owner-2", 120_001), false);
    second.releaseConnection("fixture", "owner-2");
    assert.equal(second.acquireConnection("fixture", "owner-2", 210_000), false);
    assert.equal(second.acquireConnection("fixture", "owner-2", 210_001), true);
    assert.equal(first.renewConnection("fixture", "owner-1", 210_001), false);
    first.releaseConnection("fixture", "owner-1");
    assert.equal(second.renewConnection("fixture", "owner-2", 210_002), true);
  } finally {
    first.close();
    second.close();
  }
});

test("reads seconds and keeps the code of normalized typed Telegram flood errors", () => {
  const normal = tl.RpcError.fromTl({ errorCode: 420, errorMessage: "FLOOD_WAIT_12" });
  const premium = tl.RpcError.fromTl({ errorCode: 420, errorMessage: "FLOOD_PREMIUM_WAIT_7" });
  assert.equal(normal.text, "FLOOD_WAIT_%d");
  assert.equal(premium.text, "FLOOD_PREMIUM_WAIT_%d");
  assert.deepEqual(floodWait(normal, 100), { code: "FLOOD_WAIT", retryAt: 12_100, scope: "global" });
  assert.deepEqual(floodWait(premium, 100), { code: "FLOOD_PREMIUM_WAIT", retryAt: 7_100, scope: "global" });
  const unknown = tl.RpcError.fromTl({ errorCode: 420, errorMessage: "FLOOD_WAIT" });
  assert.deepEqual(floodWait(unknown, 100), { code: "FLOOD_WAIT_UNKNOWN", retryAt: null, scope: "global" });
});

test("shares identical SDK work until the last subscriber cancels", async (t) => {
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  const queue = createTelegramQueue({ backups, now: () => 42 });
  const first = new AbortController();
  let complete;
  let executions = 0;
  const work = ({ signal }) => {
    executions++;
    assert.equal(signal.aborted, false);
    return new Promise((resolve) => { complete = resolve; });
  };
  try {
    const a = queue.run({ key: "shared", target: "fixture", signal: first.signal }, work);
    const b = queue.run({ key: "shared", target: "fixture" }, work);
    await eventually(() => complete);
    first.abort(interrupted());
    await assert.rejects(a, { code: "CANCELLED" });
    complete("done");
    assert.equal(await b, "done");
    assert.equal(executions, 1);
    assert.deepEqual(floodWait(new tl.RpcError(420, "FLOOD_PREMIUM_WAIT_9"), 100),
      { code: "FLOOD_PREMIUM_WAIT", retryAt: 9_100, scope: "global" });
    assert.deepEqual(floodWait({ code: 420, text: "FLOOD_WAIT" }, 100),
      { code: "FLOOD_WAIT_UNKNOWN", retryAt: null, scope: "global" });
  } finally {
    complete?.();
    await queue.stop();
    backups.close();
  }
});
