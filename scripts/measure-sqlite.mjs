import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import Database from "better-sqlite3";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { startPlane } from "../plane-server.js";
import { configureWal, sqliteInfo, walJournalSizeLimit } from "../sqlite-maintenance.js";
import { openCipher, openProtectedBackups, snapshotCipherDatabase } from "../vault-storage.js";
import { vaultPaths } from "../vault-paths.js";
import { fixtureCredentials, fixtureSession } from "../test/fixtures.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const day = 24 * 60 * 60_000;
const baseTime = 1_800_000_000_000;
const defaultBinding = join(root, "release", "win-unpacked", "resources", "runtime", "sqlcipher.node");

function parseArgs(argv) {
  const result = { accounts: 300, iterations: 200, httpIterations: 80 };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--json") result.json = true;
    else if (arg === "--sqlcipher") result.sqlcipher = argv[++index];
    else if (arg === "--accounts") result.accounts = Number(argv[++index]);
    else if (arg === "--iterations") result.iterations = Number(argv[++index]);
    else if (arg === "--http-iterations") result.httpIterations = Number(argv[++index]);
    else if (arg === "--skip-contention") result.skipContention = true;
    else throw new Error("Unknown argument: " + arg);
  }
  return result;
}

const args = parseArgs(process.argv.slice(2));
const binding = args.sqlcipher ?? process.env.PLANE_TEST_SQLCIPHER ?? (existsSync(defaultBinding) ? defaultBinding : null);
if (binding && !existsSync(binding)) throw new Error("SQLCipher binding not found: " + binding);

function round(value, digits = 4) {
  return Number(value.toFixed(digits));
}

function percentile(sorted, fraction) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function stats(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    samples: sorted.length,
    minMs: round(sorted[0]),
    p50Ms: round(percentile(sorted, 0.5)),
    p95Ms: round(percentile(sorted, 0.95)),
    p99Ms: round(percentile(sorted, 0.99)),
    maxMs: round(sorted.at(-1)),
    meanMs: round(sum / Math.max(1, sorted.length)),
  };
}

function measureSync(action, iterations) {
  const samples = [];
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    action(index);
    samples.push(performance.now() - start);
  }
  return stats(samples);
}

async function measureAsync(action, iterations) {
  const samples = [];
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    await action(index);
    samples.push(performance.now() - start);
  }
  return stats(samples);
}

function temporaryDirectory(prefix = "plane-measure-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanup(directory) {
  if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function fileSizes(databasePath) {
  const sizes = {};
  for (const [name, suffix] of [["database", ""], ["wal", "-wal"], ["shm", "-shm"], ["journal", "-journal"]]) {
    const path = databasePath + suffix;
    sizes[name] = existsSync(path) ? statSync(path).size : 0;
  }
  sizes.total = Object.values(sizes).reduce((total, size) => total + size, 0);
  return sizes;
}

function sessionString(index) {
  return "fixture-session-" + Buffer.alloc(256, index % 251).toString("base64");
}

function populate(store, count) {
  const start = performance.now();
  for (let index = 1; index <= count; index++) {
    const id = String(1000 + index);
    store.save({
      id,
      name: "Synthetic account " + id,
      username: "user" + index,
      twoFactor: index % 3 === 0,
      premium: index % 5 === 0,
      phone: "+1202555" + String(index).padStart(4, "0"),
      stars: { amount: String(index % 500), nanos: index % 100 },
      sessionHealth: { state: index % 17 === 0 ? "inactive" : "active", checkedAt: baseTime, lastSuccessAt: baseTime },
    }, sessionString(index), { profile: baseTime, stars: baseTime });
  }
  const ms = performance.now() - start;
  return { accounts: count, ms: round(ms), perAccountMs: round(ms / Math.max(1, count)) };
}

function httpRequest(origin, path, options = {}) {
  return fetch(origin + "/api/" + path, {
    ...options,
    headers: { Origin: origin, ...(options.body && { "Content-Type": "application/json" }) },
  });
}

async function inspectClosed(databasePath, key) {
  const db = binding && key ? openCipher(databasePath, binding, key) : new Database(databasePath, { readonly: true });
  try {
    if (binding && key) configureWal(db);
    return {
      ...sqliteInfo(db),
      pageSize: db.pragma("page_size", { simple: true }),
      pageCount: db.pragma("page_count", { simple: true }),
      freelistCount: db.pragma("freelist_count", { simple: true }),
      userVersion: db.pragma("user_version", { simple: true }),
    };
  } finally {
    db.close();
  }
}

async function benchmarkStore({ label, open, key, inspectKey }) {
  const directory = temporaryDirectory("plane-bench-");
  const databasePath = join(directory, "accounts.sqlite");
  let store;
  let server;
  try {
    const openStart = performance.now();
    store = open(directory);
    const openMs = performance.now() - openStart;
    const population = populate(store, args.accounts);
    const ids = store.list().map(({ id }) => id);
    const target = ids[0];
    const other = ids[1] ?? target;
    const operations = {
      list: measureSync(() => store.list(), args.iterations),
      profile: measureSync(() => store.profile(target), args.iterations),
      saveUpdate: measureSync((index) => {
        store.save({ id: other, name: "Updated " + index, username: "user-updated" }, sessionString(2), { profile: baseTime });
      }, args.iterations),
      updateProfile: measureSync((index) => {
        store.updateProfile(other, store.sessionVersion(other), { name: "Refreshed " + index }, undefined, { profile: baseTime + index });
      }, args.iterations),
      pauseWrite: measureSync((index) => {
        store.setPause("key:bench-" + (index % 10), "FLOOD_WAIT", baseTime + 1_000_000 + index);
      }, args.iterations),
      pauseRead: measureSync(() => store.pause("global", baseTime), args.iterations),
    };
    store.setLoginHistory(target, true);
    operations.loginHistory = measureSync((index) => {
      const now = baseTime + 10_000_000 + index * 1_000;
      store.loginHistory(target, now, [{ type: "new_login", receivedAt: now - 500 }]);
    }, Math.min(args.iterations, 120));

    server = await startPlane({
      directory, protectedStore: store, assets: directory, port: 0,
      queueOptions: { now: () => baseTime },
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    for (let index = 0; index < 5; index++) await httpRequest(origin, "accounts");
    const http = {
      accounts: await measureAsync(async () => { const response = await httpRequest(origin, "accounts"); await response.json(); }, args.httpIterations),
      config: await measureAsync(async () => { const response = await httpRequest(origin, "config"); await response.json(); }, args.httpIterations),
      accountsAfterWrite: await measureAsync(async (index) => {
        store.save({ id: other, name: "UI write " + index, username: "user-updated" }, sessionString(2), { profile: baseTime });
        const response = await httpRequest(origin, "accounts");
        await response.json();
      }, args.httpIterations),
      languageWrite: await measureAsync(async (index) => {
        const response = await httpRequest(origin, "preferences/language", {
          method: "POST", body: JSON.stringify({ locale: index % 2 ? "ru" : "en" }),
        });
        if (response.status !== 204) throw new Error("Unexpected language status " + response.status);
      }, Math.min(args.httpIterations, 50)),
    };
    const filesWhileOpen = fileSizes(databasePath);
    await server.shutdown();
    server = null;
    store = null;
    const filesAfterClose = fileSizes(databasePath);
    const database = await inspectClosed(databasePath, inspectKey);
    return {
      label, openMs: round(openMs), population, operations, http,
      filesWhileOpen, filesAfterClose, database,
    };
  } finally {
    if (server) await server.shutdown().catch(() => {});
    else store?.close();
    cleanup(directory);
  }
}

function openRawWithTimeout(databasePath, key, timeout) {
  const options = { timeout };
  if (binding) options.nativeBinding = binding;
  const db = new Database(databasePath, options);
  if (binding) {
    const quote = String.fromCharCode(34);
    db.pragma("key = " + quote + "x'" + key.toString("hex") + "'" + quote);
    db.pragma("synchronous = FULL");
  }
  return db;
}

const childCode = `
import Database from "better-sqlite3";
import { writeFileSync } from "node:fs";
const binding = process.env.PLANE_BENCH_BINDING;
const options = { timeout: 5000 };
if (binding) options.nativeBinding = binding;
const db = new Database(process.env.PLANE_BENCH_DB, options);
const keyHex = process.env.PLANE_BENCH_KEY;
if (binding) {
  const quote = String.fromCharCode(34);
  db.pragma("key = " + quote + "x'" + keyHex + "'" + quote);
  db.pragma("synchronous = FULL");
}
db.pragma("busy_timeout = 5000");
const lock = process.env.PLANE_BENCH_LOCK;
db.exec(lock === "exclusive" ? "BEGIN EXCLUSIVE" : "BEGIN IMMEDIATE");
db.prepare("UPDATE app_settings SET value = ? WHERE name = 'bench-probe'").run("held-" + Date.now());
writeFileSync(process.env.PLANE_BENCH_READY, "ready");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.PLANE_BENCH_HOLD));
db.exec("COMMIT");
db.close();
`;

async function runBlockedScenario({ databasePath, key, label, bank, lock, holdMs, timeout, action }) {
  const directory = temporaryDirectory("plane-bench-lock-");
  const ready = join(directory, "ready");
  let db;
  let child;
  try {
    db = openRawWithTimeout(databasePath, key, timeout);
    const env = {
      ...process.env,
      PLANE_BENCH_DB: databasePath,
      PLANE_BENCH_BINDING: binding ?? "",
      PLANE_BENCH_KEY: key ? key.toString("hex") : "",
      PLANE_BENCH_LOCK: lock,
      PLANE_BENCH_READY: ready,
      PLANE_BENCH_HOLD: String(holdMs),
    };
    child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let childError = "";
    child.stderr.on("data", (chunk) => { childError += chunk; });
    const deadline = performance.now() + 5_000;
    while (!existsSync(ready)) {
      if (child.exitCode !== null) throw new Error("Writer helper exited early: " + childError);
      if (performance.now() > deadline) throw new Error("Writer helper did not become ready");
      await wait(5);
    }
    const start = performance.now();
    try {
      action(db);
      return { label, bank, lock, holdMs, timeoutMs: timeout, ok: true, elapsedMs: round(performance.now() - start) };
    } catch (error) {
      return {
        label, bank, lock, holdMs, timeoutMs: timeout, ok: false,
        elapsedMs: round(performance.now() - start), code: error.code ?? error.message,
      };
    }
  } finally {
    db?.close();
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (child) {
      await new Promise((resolveExit) => {
        if (child.exitCode !== null || child.signalCode !== null) resolveExit();
        else child.once("exit", resolveExit);
      });
    }
    cleanup(directory);
  }
}

async function contentionBenchmark() {
  const key = randomBytes(32);
  const deleteDir = temporaryDirectory("plane-bench-delete-");
  const walDir = temporaryDirectory("plane-bench-wal-");
  try {
    const openSeed = (directory, wal) => {
      const store = binding
        ? openProtectedBackups({ directory, nativeBinding: binding, key, wal })
        : openBackups(directory);
      store.saveSetting("bench-probe", "seed");
      store.save({ id: "900", name: "Synthetic" }, "fixture-session-seed");
      store.close();
    };
    openSeed(deleteDir, false);
    if (binding) openSeed(walDir, true);
    else {
      const raw = new Database(join(walDir, "accounts.sqlite"));
      raw.pragma("journal_mode = WAL");
      raw.close();
    }
    const deletePath = join(deleteDir, "accounts.sqlite");
    const walPath = join(walDir, "accounts.sqlite");
    const scenarios = [];
    for (const [journal, databasePath] of [["delete", deletePath], ["wal", walPath]]) {
      scenarios.push(await runBlockedScenario({
        databasePath, key, bank: journal, label: "reader during EXCLUSIVE writer, timeout 5000", lock: "exclusive",
        holdMs: 500, timeout: 5000, action: (db) => db.prepare("SELECT count(*) FROM accounts").pluck().get(),
      }));
      scenarios.push(await runBlockedScenario({
        databasePath, key, bank: journal, label: "reader during EXCLUSIVE writer, timeout 250", lock: "exclusive",
        holdMs: 1000, timeout: 250, action: (db) => db.prepare("SELECT count(*) FROM accounts").pluck().get(),
      }));
      const write = (db) => {
        db.exec("BEGIN IMMEDIATE");
        try {
          db.prepare("UPDATE app_settings SET value = ? WHERE name = 'bench-probe'").run("parent-" + journal);
          db.exec("COMMIT");
        } catch (error) {
          if (db.inTransaction) db.exec("ROLLBACK");
          throw error;
        }
      };
      scenarios.push(await runBlockedScenario({
        databasePath, key, bank: journal, label: "writer during IMMEDIATE writer, timeout 5000", lock: "immediate",
        holdMs: 500, timeout: 5000, action: write,
      }));
      scenarios.push(await runBlockedScenario({
        databasePath, key, bank: journal, label: "writer during IMMEDIATE writer, timeout 250", lock: "immediate",
        holdMs: 1000, timeout: 250, action: write,
      }));
    }
    return { binding: Boolean(binding), scenarios };
  } finally {
    key.fill(0);
    cleanup(deleteDir);
    cleanup(walDir);
  }
}

async function snapshotProof() {
  if (!binding) return { binding: false };
  const directory = temporaryDirectory("plane-bench-snapshot-");
  const key = randomBytes(32);
  const walDir = temporaryDirectory("plane-bench-snapshot-wal-");
  try {
    const options = { directory, nativeBinding: binding, key };
    const store = openProtectedBackups(options);
    try {
      store.save({ id: "701", name: "Before WAL" }, "fixture-session-701");
      store.save({ id: "702", name: "Also before WAL" }, "fixture-session-702");
    } finally {
      store.close();
    }
    const writer = openCipher(join(directory, "accounts.sqlite"), binding, key);
    let naiveRows;
    let snapshotRows;
    let snapshotMs;
    try {
      writer.pragma("journal_mode = WAL");
      writer.pragma("wal_autocheckpoint = 0");
      writer.pragma("synchronous = FULL");
      writer.prepare(`INSERT INTO accounts (id, profile, updated) VALUES (?, ?, ?)`)
        .run("703", JSON.stringify({ id: "703", name: "Uncheckpointed WAL row" }), Date.now());
      writer.prepare("INSERT INTO account_local (account_id, added_at) VALUES (?, ?)").run("703", Date.now());
      writer.prepare("INSERT INTO account_sessions (account_id, session, version) VALUES (?, ?, ?)")
        .run("703", "fixture-session-703", "wal-version");
      writer.prepare("INSERT INTO account_state (account_id, health, freshness) VALUES (?, ?, ?)").run("703", null, "{}");
      const naivePath = join(walDir, "naive.sqlite");
      copyFileSync(join(directory, "accounts.sqlite"), naivePath);
      const naive = openCipher(naivePath, binding, key);
      try {
        naiveRows = naive.prepare("SELECT id FROM accounts ORDER BY id").pluck().all();
      } catch (error) {
        naiveRows = { error: error.code ?? error.message };
      } finally {
        naive.close();
      }
      const snapshotPath = join(walDir, "snapshot.sqlite");
      const start = performance.now();
      snapshotCipherDatabase(join(directory, "accounts.sqlite"), snapshotPath, binding, key);
      snapshotMs = performance.now() - start;
      const snapshot = openCipher(snapshotPath, binding, key);
      try {
        snapshotRows = snapshot.prepare("SELECT id FROM accounts ORDER BY id").pluck().all();
      } finally {
        snapshot.close();
      }
      return {
        binding: true,
        writerJournalMode: String(writer.pragma("journal_mode", { simple: true })).toLowerCase(),
        walFileBytes: fileSizes(join(directory, "accounts.sqlite")).wal,
        naiveMainFileCopyRows: naiveRows,
        sqlcipherExportSnapshotRows: snapshotRows,
        snapshotMs: round(snapshotMs),
        snapshotBytes: statSync(snapshotPath).size,
      };
    } finally {
      writer.close();
    }
  } finally {
    key.fill(0);
    cleanup(directory);
    cleanup(walDir);
  }
}

async function walJournalSizeBenchmark() {
  if (!binding) return { binding: false };
  const directory = temporaryDirectory("plane-bench-wal-size-");
  const key = randomBytes(32);
  try {
    const store = openProtectedBackups({ directory, nativeBinding: binding, key });
    const databasePath = join(directory, "accounts.sqlite");
    let maxWalBytes = 0;
    let samples = 0;
    try {
      store.save({ id: "501", name: "WAL journal fixture" }, "fixture-session-501");
      const start = performance.now();
      for (let index = 0; index < 1200; index++) {
        store.save({ id: "501", name: "WAL journal fixture " + index }, "fixture-session-501");
        if (index % 25 === 0) {
          const wal = fileSizes(databasePath).wal;
          if (wal > 0) samples++;
          if (wal > maxWalBytes) maxWalBytes = wal;
        }
      }
      const elapsedMs = performance.now() - start;
      const whileOpen = fileSizes(databasePath);
      return {
        binding: true,
        commits: 1200,
        elapsedMs: round(elapsedMs),
        perCommitMs: round(elapsedMs / 1200),
        journalSizeLimitBytes: walJournalSizeLimit,
        autoCheckpointPages: 1000,
        maxWalBytesObserved: maxWalBytes,
        walSamples: samples,
        filesWhileOpen: whileOpen,
      };
    } finally {
      store.close();
    }
  } finally {
    key.fill(0);
    cleanup(directory);
  }
}

async function maintenanceBenchmark() {
  const directory = temporaryDirectory("plane-bench-maintenance-");
  const databasePath = join(directory, "accounts.sqlite");
  let store;
  try {
    store = openBackups(directory);
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    for (let index = 1; index <= 50; index++) {
      store.save({ id: String(1000 + index), name: "Account " + index }, sessionString(index));
    }
    for (let index = 1; index <= 10; index++) store.setLoginHistory(String(1000 + index), true);
    store.close();
    store = null;

    const raw = new Database(databasePath);
    try {
      const lease = raw.prepare("INSERT INTO session_connections (key, owner, expires) VALUES (?, ?, ?)");
      for (let index = 0; index < 2000; index++) lease.run("stale-" + index, "owner", baseTime - 1);
      lease.run("active", "owner", baseTime + 60_000);
      lease.run("equal", "owner", baseTime);
      const pause = raw.prepare("INSERT INTO network_pauses (scope, code, retry_at, resume_after) VALUES (?, ?, ?, ?)");
      for (let index = 0; index < 500; index++) pause.run("key:old-" + index, "FLOOD_WAIT", baseTime - 1, null);
      pause.run("key:future", "FLOOD_WAIT", baseTime + 60_000, null);
      pause.run("key:permanent", "AUTH_KEY_DUPLICATED", null, null);
      pause.run("global", "FLOOD_WAIT_UNKNOWN", null, baseTime + 60_000);
      const event = raw.prepare("INSERT INTO account_login_history (account_id, type, received_at) VALUES (?, ?, ?)");
      for (let account = 1; account <= 10; account++) {
        for (let eventIndex = 0; eventIndex < 50; eventIndex++) {
          event.run(String(1000 + account), "new_login", baseTime - 8 * day - eventIndex);
        }
        event.run(String(1000 + account), "new_login", baseTime - 500);
      }
    } finally {
      raw.close();
    }
    const beforeBytes = statSync(databasePath).size;
    store = openBackups(directory);
    const start = performance.now();
    const deleted = store.maintenance(baseTime);
    const maintenanceMs = performance.now() - start;
    const repeatStart = performance.now();
    const repeated = store.maintenance(baseTime);
    const repeatMs = performance.now() - repeatStart;
    const optimizeStart = performance.now();
    const optimizeResult = store.optimize();
    const optimizeMs = performance.now() - optimizeStart;
    const keep = {
      equalLeaseStillBlocks: !store.acquireConnection("equal", "another", baseTime),
      activeLeaseStillBlocks: !store.acquireConnection("active", "another", baseTime),
      futurePause: store.pause("key:future", baseTime),
      permanentPause: store.pause("key:permanent", baseTime),
      unknownPause: store.pause("global", baseTime),
      historyEvents: store.loginHistory("1001", baseTime).events.length,
    };
    const afterPopulated = fileSizes(databasePath);
    store.close();
    store = null;
    let after;
    const check = new Database(databasePath, { readonly: true });
    try {
      after = {
        connections: check.prepare("SELECT count(*) FROM session_connections").pluck().get(),
        pauses: check.prepare("SELECT count(*) FROM network_pauses").pluck().get(),
        history: check.prepare("SELECT count(*) FROM account_login_history").pluck().get(),
      };
    } finally {
      check.close();
    }
    return {
      deleted: { connections: deleted.connections, pauses: deleted.pauses },
      maintenanceMs: round(maintenanceMs),
      repeatMs: round(repeatMs),
      repeated,
      optimizeMs: round(optimizeMs),
      optimizeResult,
      remaining: after,
      keep,
      sizes: { beforeBytes, afterBytes: statSync(databasePath).size, during: afterPopulated },
    };
  } finally {
    store?.close();
    cleanup(directory);
  }
}

async function vacuumBenchmark() {
  if (!binding) return { binding: false };
  const directory = temporaryDirectory("plane-bench-vacuum-");
  const key = randomBytes(32);
  try {
    const options = { directory, nativeBinding: binding, key };
    const paths = vaultPaths(directory);
    let store = openProtectedBackups(options);
    try {
      for (let index = 0; index < 200; index++) {
        store.save({ id: String(2000 + index), name: "Vacuum fixture " + "x".repeat(2048) + index }, sessionString(index));
      }
      for (let index = 10; index < 200; index++) store.remove(String(2000 + index));
    } finally {
      store.close();
    }
    const beforeBytes = statSync(paths.database).size;
    store = openProtectedBackups(options);
    let result;
    let vacuumMs;
    let remaining;
    try {
      const start = performance.now();
      result = store.vacuum();
      vacuumMs = performance.now() - start;
      remaining = store.list().length;
    } finally {
      store.close();
    }
    const afterBytes = statSync(paths.database).size;
    const snapshot = openCipher(result.snapshot, binding, key);
    let snapshotValid;
    try {
      snapshotValid = snapshot.pragma("cipher_integrity_check").length === 0 &&
        snapshot.pragma("integrity_check", { simple: true }) === "ok" &&
        snapshot.prepare("SELECT count(*) FROM accounts").pluck().get() === 10;
    } finally {
      snapshot.close();
    }
    return {
      binding: true, accountsBefore: 200, accountsAfter: remaining,
      beforeBytes, afterBytes, savedBytes: beforeBytes - afterBytes,
      vacuumMs: round(vacuumMs), snapshotValid, snapshotBytes: statSync(result.snapshot).size,
    };
  } finally {
    key.fill(0);
    cleanup(directory);
  }
}

async function networkWaitBenchmark() {
  const directory = temporaryDirectory("plane-bench-network-");
  const databasePath = join(directory, "accounts.sqlite");
  let server;
  try {
    const store = openBackups(directory);
    try {
      store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
      store.save({ id: "101", name: "Before" }, writeStringSession(fixtureSession(1)));
    } finally {
      store.close();
    }
    let release;
    const gate = new Promise((resolveGate) => { release = resolveGate; });
    let markStarted;
    const started = new Promise((resolveStarted) => { markStarted = resolveStarted; });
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
    try {
      const jobResponse = await httpRequest(origin, "accounts/refresh", {
        method: "POST", body: JSON.stringify({ ids: ["101"], fields: ["profile"] }),
      });
      if (jobResponse.status !== 202) throw new Error("Refresh start failed: " + jobResponse.status);
      const job = await jobResponse.json();
      await started;

      const listStarted = performance.now();
      const listResponse = await httpRequest(origin, "accounts");
      await listResponse.json();
      const listMs = performance.now() - listStarted;

      const languageStarted = performance.now();
      const languageResponse = await httpRequest(origin, "preferences/language", {
        method: "POST", body: JSON.stringify({ locale: "en" }),
      });
      const languageMs = performance.now() - languageStarted;
      if (languageResponse.status !== 204) throw new Error("Language write failed: " + languageResponse.status);

      const second = new Database(databasePath, { timeout: 300 });
      let secondWriteMs;
      try {
        const writeStart = performance.now();
        second.prepare(`INSERT INTO app_settings (name, value) VALUES ('probe', 'during-network')
          ON CONFLICT(name) DO UPDATE SET value = excluded.value`).run();
        secondWriteMs = performance.now() - writeStart;
      } finally {
        second.close();
      }
      release();
      let result;
      for (let attempt = 0; attempt < 100; attempt++) {
        const statusResponse = await httpRequest(origin, "accounts/refresh/" + job.id);
        const status = await statusResponse.json();
        if (status.done) {
          result = status;
          break;
        }
        await wait(10);
      }
      return {
        refreshState: result?.results?.[0]?.state ?? null,
        accountsDuringWaitMs: round(listMs),
        languageWriteDuringWaitMs: round(languageMs),
        secondConnectionWriteDuringWaitMs: round(secondWriteMs),
        secondConnectionTimeoutMs: 300,
      };
    } finally {
      release();
      await server.shutdown();
      server = null;
    }
  } finally {
    if (server) await server.shutdown().catch(() => {});
    cleanup(directory);
  }
}

function packageVersion(name) {
  try {
    const path = require.resolve(name + "/package.json");
    return JSON.parse(readFileSync(path, "utf8")).version;
  } catch {
    return null;
  }
}

function engines() {
  const plain = new Database(":memory:");
  let plainInfo;
  try { plainInfo = sqliteInfo(plain); } finally { plain.close(); }
  let cipherInfo = null;
  if (binding) {
    const cipher = new Database(":memory:", { nativeBinding: binding });
    try { cipherInfo = sqliteInfo(cipher); } finally { cipher.close(); }
  }
  return {
    node: process.version,
    betterSqlite3: packageVersion("better-sqlite3"),
    sqlcipherBinding: Boolean(binding),
    plain: plainInfo,
    sqlcipher: cipherInfo,
  };
}

const report = {
  generatedAt: new Date().toISOString(),
  settings: {
    accounts: args.accounts, iterations: args.iterations, httpIterations: args.httpIterations,
    sqlcipherBinding: binding ? "configured" : "not found",
  },
  engines: engines(),
  benchmarks: {},
  contention: null,
  snapshot: null,
  walJournal: null,
  maintenance: null,
  vacuum: null,
  networkWait: null,
};

report.benchmarks.plainDelete = await benchmarkStore({
  label: "better-sqlite3 rollback journal (DELETE)",
  open: (directory) => openBackups(directory),
  inspectKey: null,
});

if (binding) {
  const deleteKey = randomBytes(32);
  const walKey = randomBytes(32);
  const deleteDir = temporaryDirectory("plane-bench-protected-delete-");
  const walDir = temporaryDirectory("plane-bench-protected-wal-");
  try {
    report.benchmarks.sqlcipherDelete = await benchmarkStore({
      label: "SQLCipher rollback journal (DELETE, wal:false)",
      open: (directory) => openProtectedBackups({
        directory, nativeBinding: binding, key: deleteKey, settings: fixtureCredentials, wal: false,
      }),
      inspectKey: deleteKey,
    });
    report.benchmarks.sqlcipherWalDefault = await benchmarkStore({
      label: "SQLCipher WAL default after checks (synchronous=FULL, busy_timeout=250, journal_size_limit=4 MiB)",
      open: (directory) => openProtectedBackups({
        directory, nativeBinding: binding, key: walKey, settings: fixtureCredentials,
      }),
      inspectKey: walKey,
    });
  } finally {
    deleteKey.fill(0);
    walKey.fill(0);
    cleanup(deleteDir);
    cleanup(walDir);
  }
  if (!args.skipContention) {
    report.contention = await contentionBenchmark();
    report.snapshot = await snapshotProof();
    report.walJournal = await walJournalSizeBenchmark();
  }
  report.vacuum = await vacuumBenchmark();
}

report.maintenance = await maintenanceBenchmark();
report.networkWait = await networkWaitBenchmark();

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const lines = [];
  lines.push(`Node ${report.engines.node}, better-sqlite3 ${report.engines.betterSqlite3}`);
  lines.push(`SQLite ${report.engines.plain.version} (WAL-reset fix: ${report.engines.plain.walResetFixed})`);
  if (report.engines.sqlcipher) {
    const cipher = report.engines.sqlcipher;
    lines.push(`SQLCipher ${cipher.cipherVersion} / SQLite ${cipher.version} (WAL-reset fix: ${cipher.walResetFixed})`);
  }
  for (const [name, benchmark] of Object.entries(report.benchmarks)) {
    lines.push(`\n[${name}] ${benchmark.label}`);
    lines.push(`  open ${benchmark.openMs} ms, populate ${benchmark.population.accounts} accounts: ${benchmark.population.ms} ms`);
    for (const [operation, value] of Object.entries(benchmark.operations)) {
      lines.push(`  ${operation}: p50=${value.p50Ms} p95=${value.p95Ms} p99=${value.p99Ms} max=${value.maxMs} ms`);
    }
    for (const [operation, value] of Object.entries(benchmark.http)) {
      lines.push(`  api ${operation}: p50=${value.p50Ms} p95=${value.p95Ms} p99=${value.p99Ms} max=${value.maxMs} ms`);
    }
    lines.push(`  journal=${benchmark.database.journalMode}, pages=${benchmark.database.pageCount}, freelist=${benchmark.database.freelistCount}, filesOpen=${JSON.stringify(benchmark.filesWhileOpen)}`);
  }
  if (report.contention) {
    lines.push("\n[contention]");
    for (const scenario of report.contention.scenarios) {
      lines.push(`  ${scenario.bank}/${scenario.label}: ${scenario.ok ? "ok" : scenario.code} in ${scenario.elapsedMs} ms`);
    }
  }
  if (report.snapshot?.binding) {
    lines.push("\n[snapshot] " + JSON.stringify(report.snapshot));
  }
  if (report.walJournal?.binding) {
    lines.push("\n[walJournal] " + JSON.stringify(report.walJournal));
  }
  lines.push("\n[maintenance] " + JSON.stringify(report.maintenance));
  if (report.vacuum?.binding) lines.push("[vacuum] " + JSON.stringify(report.vacuum));
  lines.push("[networkWait] " + JSON.stringify(report.networkWait));
  console.log(lines.join("\n"));
}
