import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { stageFiles } from "../desktop/stage-files.mjs";
import { startPlane } from "../plane-server.js";
import { configureWal, enableWal, sqliteInfo, walResetFixed } from "../sqlite-maintenance.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

test("reports SQLite version and enables WAL only with the 3.51.3+ reset fix", async (t) => {
  assert.equal(walResetFixed("3.51.2"), false);
  assert.equal(walResetFixed("3.51.3"), true);
  assert.equal(walResetFixed("3.53.1"), true);
  assert.equal(walResetFixed("3.9.9"), false);
  assert.equal(walResetFixed("4.0.0"), true);

  const directory = await temporaryDirectory(t);
  const db = new Database(join(directory, "wal.sqlite"));
  try {
    const info = sqliteInfo(db);
    assert.equal(info.walResetFixed, walResetFixed(info.version));
    assert.match(info.sourceId, /^\d{4}-\d{2}-\d{2} /);
    assert.equal(info.journalMode.toLowerCase(), "delete");
    const wal = enableWal(db);
    assert.equal(wal.journalMode.toLowerCase(), "wal");
    assert.equal(wal.synchronous, 2);
    assert.equal(wal.busyTimeout, 250);
    assert.equal(db.pragma("journal_size_limit", { simple: true }), 4 * 1024 * 1024);
    assert.equal(db.pragma("wal_autocheckpoint", { simple: true }), 1000);
    db.exec("CREATE TABLE sample (id INTEGER PRIMARY KEY, value TEXT)");
    db.prepare("INSERT INTO sample (value) VALUES (?)").run("kept");
  } finally {
    db.close();
  }
  const reopened = new Database(join(directory, "wal.sqlite"));
  try {
    const configured = configureWal(reopened);
    assert.equal(configured.journalMode.toLowerCase(), "wal");
    assert.equal(configured.busyTimeout, 250);
    assert.equal(reopened.prepare("SELECT value FROM sample").pluck().get(), "kept");
  } finally {
    reopened.close();
  }

  const oldVersion = {
    prepare(sql) {
      if (/sqlite_version/.test(sql)) return { pluck: () => ({ get: () => "3.51.2" }) };
      if (/sqlite_source_id/.test(sql)) return { pluck: () => ({ get: () => "2025-01-01 old" }) };
      throw new Error("Unexpected statement: " + sql);
    },
    pragma(name) {
      if (name === "cipher_version") throw new Error("not SQLCipher");
      if (name === "journal_mode") return "delete";
      if (name === "synchronous" || name === "busy_timeout") return 0;
      throw new Error("Unexpected pragma: " + name);
    },
  };
  assert.throws(() => enableWal(oldVersion), /3\.51\.3/);
});

test("maintenance removes expired leases, pauses and history without touching active records", async (t) => {
  const directory = await temporaryDirectory(t);
  const now = 10_000_000_000;
  let store = openBackups(directory);
  store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
  store.save({ id: "101", name: "Synthetic" }, writeStringSession(fixtureSession(1)));
  store.close();

  const path = join(directory, "accounts.sqlite");
  const raw = new Database(path);
  try {
    const lease = raw.prepare("INSERT INTO session_connections (key, owner, expires) VALUES (?, ?, ?)");
    lease.run("stale", "old-owner", now - 1);
    lease.run("equal", "owner-equal", now);
    lease.run("active", "owner-active", now + 1);
    const pause = raw.prepare("INSERT INTO network_pauses (scope, code, retry_at, resume_after) VALUES (?, ?, ?, ?)");
    pause.run("key:expired", "FLOOD_WAIT", now, null);
    pause.run("key:future", "FLOOD_WAIT", now + 1, null);
    pause.run("key:permanent", "AUTH_KEY_DUPLICATED", null, null);
    pause.run("global", "FLOOD_WAIT_UNKNOWN", null, now + 60_000);
    raw.prepare("INSERT INTO account_login_history_settings (account_id) VALUES ('101')").run();
    const history = raw.prepare("INSERT INTO account_login_history (account_id, type, received_at) VALUES (?, ?, ?)");
    history.run("101", "new_login", now - 8 * 24 * 60 * 60_000);
    history.run("101", "new_login", now - 1_000);
  } finally {
    raw.close();
  }

  store = openBackups(directory);
  try {
    assert.deepEqual(store.maintenance(now), { connections: 1, pauses: 1 });
    assert.equal(store.pause("key:expired", now), null);
    assert.deepEqual(store.pause("key:future", now), { scope: "key:future", code: "FLOOD_WAIT", retryAt: now + 1 });
    assert.deepEqual(store.pause("key:permanent", now), {
      scope: "key:permanent", code: "AUTH_KEY_DUPLICATED", retryAt: null,
    });
    assert.deepEqual(store.pause("global", now), {
      scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: now + 60_000,
    });
    assert.equal(store.acquireConnection("equal", "another-owner", now), false);
    assert.equal(store.acquireConnection("active", "another-owner", now), false);
    const events = store.loginHistory("101", now);
    assert.equal(events.enabled, true);
    assert.deepEqual(events.events.map(({ type, receivedAt }) => ({ type, receivedAt })), [
      { type: "new_login", receivedAt: now - 1_000 },
    ]);
    assert.ok(Array.isArray(store.optimize()));
  } finally {
    store.close();
  }

  const check = new Database(path, { readonly: true });
  try {
    assert.deepEqual(check.prepare("SELECT key FROM session_connections ORDER BY key").pluck().all(), ["active", "equal"]);
    assert.deepEqual(check.prepare("SELECT scope FROM network_pauses ORDER BY scope").pluck().all(), [
      "global", "key:future", "key:permanent",
    ]);
    assert.deepEqual(check.prepare("SELECT received_at FROM account_login_history").pluck().all(), [now - 1_000]);
  } finally {
    check.close();
  }
});

test("does not keep a database transaction or lock while waiting for Telegram", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.save({ id: "101", name: "Before" }, writeStringSession(fixtureSession(1)));
  } finally {
    store.close();
  }
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let server;
  server = await startPlane({
    directory, assets: directory, port: 0,
    clientFactory: () => ({
      async importSession() {},
      async exportSession() { return writeStringSession(fixtureSession(1)); },
      async destroy() {},
      withParams() {
        return {
          async getMe() {
            markStarted();
            await gate;
            return { id: 101, firstName: "Delayed", raw: {} };
          },
          async call() { return { hasPassword: false }; },
        };
      },
    }),
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const request = async (path, options = {}) => {
    const response = await fetch(origin + "/api/" + path, {
      ...options,
      headers: { Origin: origin, ...(options.body && { "Content-Type": "application/json" }) },
    });
    return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
  };
  try {
    const job = await request("accounts/refresh", {
      method: "POST", body: JSON.stringify({ ids: ["101"], fields: ["profile"] }),
    });
    assert.equal(job.status, 202);
    await started;

    const listStarted = performance.now();
    const list = await request("accounts");
    assert.equal(list.status, 200);
    assert.ok(performance.now() - listStarted < 500, "catalogue read waited for Telegram");

    const language = await request("preferences/language", { method: "POST", body: JSON.stringify({ locale: "en" }) });
    assert.equal(language.status, 204);

    const second = new Database(join(directory, "accounts.sqlite"), { timeout: 300 });
    try {
      const writeStarted = performance.now();
      second.prepare(`INSERT INTO app_settings (name, value) VALUES ('probe', 'during-network')
        ON CONFLICT(name) DO UPDATE SET value = excluded.value`).run();
      assert.ok(performance.now() - writeStarted < 300, "database stayed locked during network wait");
    } finally {
      second.close();
    }

    release();
    let result;
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await request("accounts/refresh/" + job.body.id);
      if (response.body.done) {
        result = response.body;
        break;
      }
      await wait(10);
    }
    assert.equal(result.results[0].state, "updated");
    const updated = (await request("accounts")).body.find(({ id }) => id === "101");
    assert.equal(updated.name, "Delayed");
  } finally {
    release();
    await server.shutdown();
  }
});

test("maintenance keeps a global unknown pause after retry_at expires while resume_after is set", async (t) => {
  const directory = await temporaryDirectory(t);
  const now = 1_000_000;
  const expected = { scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: now + 600_000 };
  let store = openBackups(directory);
  try {
    store.setUnknownPause(now + 600_000);
    store.setPause("global", "FLOOD_WAIT", now + 60_000);
    assert.deepEqual(store.pause("global", now + 120_000), expected);
    assert.deepEqual(store.maintenance(now + 120_000), { connections: 0, pauses: 0 });
    assert.deepEqual(store.pause("global", now + 120_000), expected);
  } finally {
    store.close();
  }

  let server;
  server = await startPlane({ directory, assets: directory, port: 0, queueOptions: { now: () => now + 120_000 } });
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    const response = await fetch(origin + "/api/config", { headers: { Origin: origin } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).pause, expected);
  } finally {
    await server.shutdown();
  }

  store = openBackups(directory);
  try {
    assert.deepEqual(store.pause("global", now + 120_000), expected);
    assert.equal(store.clearUnknownPause(now + 600_000).changes, 1);
    assert.equal(store.pause("global", now + 600_000), null);
    assert.deepEqual(store.maintenance(now + 600_000), { connections: 0, pauses: 1 });
  } finally {
    store.close();
  }
  const raw = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    assert.equal(raw.prepare("SELECT count(*) FROM network_pauses").pluck().get(), 0);
  } finally {
    raw.close();
  }
});

test("desktop build stages sqlite-maintenance.js and all relative runtime imports", async (t) => {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const buildSource = await readFile(join(root, "desktop", "build.mjs"), "utf8");
  assert.match(buildSource, /import \{ stageFiles \} from "\.\/stage-files\.mjs"/);
  assert.match(buildSource, /stageFiles\.map\(\(file\) => copyFile\(join\(project, file\), join\(stage, file\)\)\)/);
  const staged = new Set(stageFiles);
  assert.ok(staged.has("sqlite-maintenance.js"), "sqlite-maintenance.js must be copied into the stage");

  const pending = ["desktop/service.mjs", "desktop/main.mjs", "desktop/preload.cjs", "vault-storage.js"];
  const seen = new Set();
  const missing = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!staged.has(file)) missing.add(file);
    if (!/\.(?:mjs|cjs|js|jsx)$/.test(file)) continue;
    const source = (await readFile(join(root, file), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    const imports = [
      ...source.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\sfrom\s*)?["'](\.{1,2}\/[^"']+)["']/g),
      ...source.matchAll(/\b(?:import|require)\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g),
    ];
    for (const match of imports) {
      const target = relative(root, resolve(root, dirname(file), match[1])).replaceAll("\\", "/");
      if (target.startsWith("..")) continue;
      if (!seen.has(target)) pending.push(target);
    }
  }
  assert.deepEqual([...missing], [], "staged files are missing relative runtime modules");
  assert.ok(seen.has("sqlite-maintenance.js"));
  assert.ok(seen.has("vault-storage.js"));

  const stage = await mkdtemp(join(root, ".desktop-stage-"));
  t.after(() => rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const file of staged) {
    const destination = join(stage, file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(root, file), destination);
  }
  const stagedVault = await import(pathToFileURL(join(stage, "vault-storage.js")).href);
  assert.equal(typeof stagedVault.openProtectedBackups, "function");
  assert.equal(typeof stagedVault.snapshotCipherDatabase, "function");
  const stagedKey = await import(pathToFileURL(join(stage, "desktop", "vault-key.mjs")).href);
  assert.equal(typeof stagedKey.unlockVaultKey, "function");
});
