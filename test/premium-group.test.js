import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import Database from "better-sqlite3";
import { tl } from "@mtcute/core";
import { readStringSession, writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { readEncryptedBackupFile } from "../backup-container.js";
import { normalizeBackupAccounts, normalizeBackupOptions } from "../backup-options.js";
import { createPermitGuard, executeExportBackup, executeExportSession } from "../backup-service.js";
import { backupConfirmation, backupFileName, exportOptionsProblem, sessionsConfirmation } from "../desktop/backup-dialogs.mjs";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

/**
 * @param {any[]} calls
 * @param {(method: any, options: any, id: any, input?: any) => any} [intercept]
 */
function fakeTelegram(calls, intercept = () => undefined) {
  return () => {
    let session;
    calls.push("open");
    return {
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
            : _ === "help.getPremiumPromo"
              ? { periodOptions: [{ current: true, months: 3 }], statusText: "Active synthetic", statusEntities: [] }
              : { balance: { _: "starsAmount", amount: "20", nanos: 1 } }),
          getHistory: (peer, params) => run("getHistory", [], { peer, params }),
          getMessages: (peer, ids) => run("getMessages", [], { peer, ids }),
        };
      },
    };
  };
}

async function eventually(check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await check();
    if (result) return result;
    await wait(10);
  }
  assert.fail("Timed out waiting for the synthetic operation");
}

async function setup(t, count, clientFactory) {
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
        ...(number <= 2
          ? { premiumDetails: { active: true, months: 3, status: `Old synthetic ${id}`, date: null } }
          : {}),
      }, writeStringSession(fixtureSession(number)), { twoFactor: 123, premium: 123 });
    }
  } finally {
    store.close();
  }
  let clock = 1_000_000;
  const delays = [];
  async function launch() {
    server = await startPlane({
      directory, assets: directory, port: 0, clientFactory,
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
  const origin = () => "http://127.0.0.1:" + server.address().port;
  /**
   * @param {string} path
   * @param {{method?: string, data?: unknown, signal?: AbortSignal}} [options]
   */
  async function api(path, { method = "GET", data, signal } = {}) {
    const response = await fetch(origin() + "/api/" + path, {
      method, signal,
      headers: {
        Origin: origin(),
        ...(data !== undefined && { "Content-Type": "application/json" }),
      },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
  }
  const startPremium = (ids) => api("accounts/premium/check", { method: "POST", data: { ids } });
  const premiumDone = (id) => eventually(async () => {
    const { body } = await api("accounts/premium/check/" + id);
    return body.done && body;
  });
  return {
    directory, api, delays, premiumDone, startPremium,
    now: () => clock,
    advance: (ms) => { clock += ms; },
    async restart() {
      await server.shutdown();
      await launch();
    },
  };
}

test("mass Premium check validates limits, reuses the active job and reports per-account progress", async (t) => {
  const calls = [];
  let releaseFirst;
  const plane = await setup(t, 2, fakeTelegram(calls, (method, options, id) => {
    if (method === "getMe" && id === 101) {
      return new Promise((resolve) => {
        releaseFirst = () => resolve({ id: 101, firstName: "Checked 101", raw: {}, isPremium: true });
      });
    }
    if (method === "getMe" && id === 102) {
      return { id: 102, firstName: "Checked 102", raw: {}, isPremium: false };
    }
  }));
  const first = await plane.startPremium(["102", "101", "101"]);
  assert.equal(first.status, 202);
  assert.equal(first.body.total, 2);
  assert.equal(first.body.done, false);
  await eventually(() => releaseFirst);
  const snapshot = (await plane.api("accounts/premium/check/" + first.body.id)).body;
  assert.equal(snapshot.done, false);
  assert.equal(snapshot.current.id, "101");
  assert.equal(snapshot.total, 2);
  assert.deepEqual(snapshot.results.map(({ id, state }) => [id, state]), [["102", "updated"]]);
  const beforeDuplicate = [...calls];
  const duplicate = await plane.startPremium(["101", "102"]);
  assert.equal(duplicate.status, 202);
  assert.equal(duplicate.body.id, first.body.id);
  assert.equal(duplicate.body.total, 2);
  assert.deepEqual(calls, beforeDuplicate);
  assert.equal((await plane.startPremium(["101"])).status, 409);
  for (const bad of [
    {}, { ids: [] }, { ids: [101] }, { ids: ["bad"] }, { ids: Array.from({ length: 201 }, (_, index) => String(1000 + index)) },
  ]) {
    const response = await plane.api("accounts/premium/check", { method: "POST", data: bad });
    assert.equal(response.status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual(calls, beforeDuplicate);
  releaseFirst();
  const done = await plane.premiumDone(first.body.id);
  assert.equal(done.done, true);
  assert.deepEqual(done.results.map(({ id, state }) => [id, state]), [["102", "updated"], ["101", "updated"]]);
  assert.equal(calls.filter((call) => call === "getMe").length, 2);
  assert.equal(calls.filter((call) => call === "help.getPremiumPromo").length, 1);
  const profiles = (await plane.api("accounts")).body;
  const premium = profiles.find(({ id }) => id === "101");
  assert.equal(premium.premium, true);
  assert.equal(premium.premiumDetails.active, true);
  assert.equal(premium.premiumDetails.months, 3);
  assert.equal(premium.premiumDetails.status, "Active synthetic");
  assert.ok(plane.delays.includes(3_500));
});

test("mass Premium check keeps previous values on a partial failure and enforces Telegram flood pauses", async (t) => {
  const calls = [];
  let flood = false;
  const plane = await setup(t, 2, fakeTelegram(calls, (method, options, id) => {
    if (method === "getMe") return { id, firstName: "Checked " + id, raw: {}, isPremium: true };
    if (method === "help.getPremiumPromo") {
      if (flood) throw new tl.RpcError(420, "FLOOD_PREMIUM_WAIT_900");
      if (id === 102) throw new tl.RpcError(400, "PREMIUM_PROMO_UNAVAILABLE");
    }
  }));
  const partial = await plane.startPremium(["101", "102"]);
  assert.equal(partial.status, 202);
  const partialResult = await plane.premiumDone(partial.body.id);
  const byId = new Map(partialResult.results.map((result) => [result.id, result]));
  assert.equal(byId.get("101").state, "updated");
  assert.equal(byId.get("102").state, "partial");
  assert.equal(byId.get("102").code, "TELEGRAM_FAILED");
  assert.equal(byId.get("102").fields[0], "premium");
  assert.match(byId.get("102").reason, /TELEGRAM_FAILED/);
  const afterPartial = (await plane.api("accounts")).body;
  const failedProfile = afterPartial.find(({ id }) => id === "102");
  assert.equal(failedProfile.premiumDetails.status, "Old synthetic 102");
  const okProfile = afterPartial.find(({ id }) => id === "101");
  assert.equal(okProfile.premiumDetails.status, "Active synthetic");

  flood = true;
  const before = [...calls];
  const flooded = await plane.startPremium(["101", "102"]);
  assert.equal(flooded.status, 202);
  const floodedResult = await plane.premiumDone(flooded.body.id);
  const floodResults = new Map(floodedResult.results.map((result) => [result.id, result]));
  const firstFlood = floodedResult.results[0];
  assert.equal(firstFlood.state, "partial");
  assert.match(firstFlood.code, /^FLOOD_(PREMIUM_)?WAIT$/);
  assert.equal(firstFlood.retryAt, plane.now() + 900_000 - 0);
  assert.equal(firstFlood.scope, "global");
  assert.equal(floodResults.get(floodedResult.results[1].id).state, "skipped");
  assert.equal(floodedResult.results[1].code, firstFlood.code);
  assert.equal(calls.filter((call) => call === "help.getPremiumPromo").length, before.filter((call) => call === "help.getPremiumPromo").length + 1);
  const afterFlood = (await plane.api("accounts")).body.find(({ id }) => id === "101");
  assert.equal(afterFlood.premiumDetails.status, "Active synthetic");
  const countAfterFlood = calls.length;
  const blocked = await plane.startPremium(["101"]);
  assert.equal(blocked.status, 202);
  const blockedResult = await plane.premiumDone(blocked.body.id);
  assert.equal(blockedResult.results[0].state, "skipped");
  assert.equal(blockedResult.results[0].code, firstFlood.code);
  assert.equal(calls.length, countAfterFlood);
  await plane.restart();
  const afterRestart = await plane.startPremium(["101"]);
  assert.equal(afterRestart.status, 202);
  const restartedResult = await plane.premiumDone(afterRestart.body.id);
  assert.equal(restartedResult.results[0].state, "skipped");
  assert.equal(restartedResult.results[0].retryAt, firstFlood.retryAt);
  assert.equal(calls.length, countAfterFlood);
});

test("mass Premium check cancellation aborts the active SDK read and leaves remaining accounts skipped", async (t) => {
  const calls = [];
  let sdkSignal;
  let release;
  const plane = await setup(t, 2, fakeTelegram(calls, (method, options, id) => {
    if (method === "getMe" && id === 102) {
      sdkSignal = options.abortSignal;
      return new Promise((resolve) => {
        release = () => resolve({ id: 102, firstName: "Late synthetic", raw: {}, isPremium: false });
      });
    }
  }));
  const started = await plane.startPremium(["101", "102"]);
  assert.equal(started.status, 202);
  await eventually(() => release && sdkSignal);
  assert.equal(sdkSignal.aborted, false);
  const canceled = await plane.api("accounts/premium/check/" + started.body.id, { method: "DELETE" });
  assert.equal(canceled.status, 200);
  assert.equal(sdkSignal.aborted, true);
  release();
  const done = await plane.premiumDone(started.body.id);
  assert.deepEqual(done.results.map(({ id, state, code }) => [id, state, code]),
    [["102", "skipped", "CANCELLED"], ["101", "skipped", "CANCELLED"]]);
  assert.equal(calls.filter((call) => call === "getMe").length, 1);
  assert.deepEqual((await plane.api("accounts")).body.map(({ name }) => name), ["Original 102", "Original 101"]);
  assert.equal((await plane.api("accounts/premium/check/missing-job")).status, 404);
});

async function groupFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "plane-group-export-test-"));
  let backups = openBackups(directory);
  const canaries = {
    profile: "Synthetic profile alpha-canary",
    otherProfile: "Synthetic profile beta-canary",
    notes: "Synthetic group memo canary",
    session: writeStringSession(fixtureSession(1)),
    otherSession: writeStringSession(fixtureSession(2)),
    apiHash: "a".repeat(32),
    proxy: "socks5://fixture:group-proxy-canary@192.0.2.1:1080",
    folder: "Selected folder canary",
    otherFolder: "Unselected folder canary",
  };
  try {
    backups.saveCredentials(Number(fixtureCredentials.apiId), canaries.apiHash);
    backups.saveSetting("telegram-proxy", canaries.proxy);
    backups.saveSetting("language", "en");
    for (const [number, name] of /** @type {[number, string][]} */ ([
      [1, canaries.profile], [2, canaries.otherProfile], [3, "Synthetic profile gamma-canary"],
    ])) {
      const id = String(100 + number);
      backups.save({
        id, name, premium: number === 1, sessionHealth: { state: "active", checkedAt: 123 },
        ...(number === 1 ? { premiumDetails: { active: true, months: 3, status: "Synthetic promo", date: null } } : {}),
      }, writeStringSession(fixtureSession(number)));
    }
    const selectedFolder = backups.createFolder(canaries.folder);
    const otherFolder = backups.createFolder(canaries.otherFolder);
    backups.moveAccount("101", selectedFolder.id);
    backups.moveAccount("102", otherFolder.id);
    backups.setPause("global", "FLOOD_WAIT", 90_000);
  } finally {
    backups.close();
  }
  const db = new Database(join(directory, "accounts.sqlite"));
  try {
    db.pragma("foreign_keys = ON");
    const tag = db.prepare("INSERT INTO tags (name) VALUES (?)");
    const link = db.prepare("INSERT INTO account_tags (account_id, tag) VALUES (?, ?)");
    for (const [name] of [["alpha-tag"], ["beta-tag"], ["gamma-tag"], ["shared-tag"]]) tag.run(name);
    for (const [id, name] of [["101", "alpha-tag"], ["101", "shared-tag"], ["102", "beta-tag"],
      ["102", "shared-tag"], ["103", "gamma-tag"], ["103", "shared-tag"]]) link.run(id, name);
    const local = db.prepare("UPDATE account_local SET notes = ?, favorite = ? WHERE account_id = ?");
    local.run(canaries.notes, 1, "101");
    local.run("Unselected beta memo", 0, "102");
    local.run("Selected gamma memo", 0, "103");
    const history = db.prepare("INSERT INTO account_login_history (account_id, type, received_at) VALUES (?, ?, ?)");
    history.run("101", "login_code", 1000);
    history.run("102", "new_login", 2000);
    history.run("103", "new_login", 3000);
  } finally {
    db.close();
  }
  backups = openBackups(directory);
  t.after(async () => {
    try { backups.close(); } catch { /* already closed */ }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { directory, backups, canaries };
}

test("group export writes only selected accounts into an encrypted archive with explicit confirmation helpers", async (t) => {
  const { directory, backups, canaries } = await groupFixture(t);
  const password = "Synthetic group password";
  const normalizedAccounts = normalizeBackupAccounts(["103", "101", "101"]);
  assert.deepEqual(normalizedAccounts, ["101", "103"]);
  assert.deepEqual(normalizeBackupOptions({ sessions: true, accounts: ["103", "101"] }),
    { sessions: true, credentials: false, proxy: false, accounts: ["101", "103"] });
  assert.match(exportOptionsProblem({ sessions: false, credentials: false, proxy: false, accounts: [] }, password), /Выберите аккаунты/);
  assert.match(exportOptionsProblem({ sessions: false, credentials: false, proxy: false, accounts: "101" }, password), /список аккаунтов/);
  assert.match(exportOptionsProblem({ sessions: false, credentials: false, proxy: false, accounts: ["101,102"] }, password), /список аккаунтов/);
  assert.match(exportOptionsProblem({
    sessions: false, credentials: false, proxy: false,
    accounts: Array.from({ length: 201 }, (_, index) => String(1000 + index)),
  }, password), /не более 200/);
  assert.equal(exportOptionsProblem({ sessions: false, credentials: false, proxy: false, accounts: ["101", "103"] }, password), null);
  const confirmation = backupConfirmation({ sessions: true, credentials: false, proxy: false, accounts: ["101", "103"] });
  assert.match(confirmation.message, /выбранных профилей \(2\)/);
  assert.match(confirmation.detail, /только для выбранных профилей \(2\)/);
  assert.match(confirmation.detail, /не всей базы Plane/);
  assert.match(confirmation.detail, /без пароля/);
  const sessionWarning = sessionsConfirmation({ sessions: true, credentials: false, proxy: false, accounts: ["101", "103"] });
  assert.match(sessionWarning.message, /выбранных аккаунтов \(2\)/);
  assert.match(sessionWarning.detail, /выбранные аккаунты \(2\)/);
  assert.equal(backupConfirmation({ sessions: false, credentials: false, proxy: false }).message,
    "Создать зашифрованную резервную копию Plane?");
  assert.equal(/\d{7,}/.test(backupFileName(new Date(2026, 11, 22, 13, 14, 15)).replace(/\d{8}-\d{6}/, "")), false);

  const guard = createPermitGuard();
  const target = join(directory, "selected.planebackup");
  const permit = guard.issue({ action: "export-backup", path: target, accounts: normalizedAccounts });
  guard.consume(permit, "export-backup");
  const result = await executeExportBackup({
    backups, permit, password,
    options: { sessions: true, credentials: false, proxy: false, accounts: ["103", "101"] },
  });
  assert.equal(result.group, true);
  assert.equal(result.accounts, 2);
  assert.equal(result.sessions, 2);
  assert.deepEqual(result.includes, { sessions: true, credentials: false, proxy: false });
  assert.equal(Object.hasOwn(result, "password"), false);
  assert.equal(Object.hasOwn(result, "snapshot"), false);
  const raw = await readFile(target);
  for (const canary of [canaries.profile, canaries.otherProfile, canaries.notes, canaries.session.slice(0, 48),
    canaries.otherSession.slice(0, 48), canaries.apiHash, "group-proxy-canary", canaries.folder, canaries.otherFolder]) {
    assert.equal(raw.includes(Buffer.from(canary, "utf8")), false, `group archive leaked ${canary}`);
  }
  const decoded = await readEncryptedBackupFile(target, password);
  assert.equal(decoded.manifest.counts.accounts, 2);
  assert.equal(decoded.manifest.counts.sessions, 2);
  assert.equal(decoded.manifest.counts.tags, 3);
  assert.deepEqual(decoded.manifest.options, { sessions: true, credentials: false, proxy: false });
  const db = new Database(decoded.snapshot, { readonly: true });
  try {
    assert.deepEqual(db.prepare("SELECT id FROM accounts ORDER BY id").pluck().all(), ["101", "103"]);
    assert.deepEqual(db.prepare("SELECT account_id FROM account_sessions ORDER BY account_id").pluck().all(), ["101", "103"]);
    assert.deepEqual(db.prepare("SELECT account_id FROM account_local ORDER BY account_id").pluck().all(), ["101", "103"]);
    assert.equal(db.prepare("SELECT notes FROM account_local WHERE account_id = '101'").pluck().get(), canaries.notes);
    assert.deepEqual(db.prepare("SELECT name FROM tags ORDER BY name").pluck().all(),
      ["alpha-tag", "gamma-tag", "shared-tag"]);
    assert.equal(db.prepare("SELECT count(*) FROM account_tags WHERE account_id = '102'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM telegram_credentials").pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM app_settings WHERE name = 'telegram-proxy'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT value FROM app_settings WHERE name = 'language'").pluck().get(), "en");
    assert.deepEqual(db.prepare("SELECT account_id FROM account_login_history ORDER BY received_at").pluck().all(),
      ["101", "103"]);
    assert.deepEqual(db.prepare("SELECT name FROM folders").pluck().all(), [canaries.folder]);
    assert.deepEqual(db.prepare("SELECT account_id FROM account_folders").pluck().all(), ["101"]);
  } finally {
    db.close();
  }

  const missingTarget = join(directory, "missing.planebackup");
  const missingPermit = guard.issue({ action: "export-backup", path: missingTarget, accounts: ["101", "999"] });
  guard.consume(missingPermit, "export-backup");
  await assert.rejects(() => executeExportBackup({
    backups, permit: missingPermit, password,
    options: { sessions: false, credentials: false, proxy: false, accounts: ["101", "999"] },
  }), (error) => {
    const failure = /** @type {any} */ (error);
    return failure.status === 409 && /уже удалены/.test(failure.message);
  });
  await assert.rejects(() => access(missingTarget));

  const mismatchTarget = join(directory, "mismatch.planebackup");
  const mismatchPermit = guard.issue({ action: "export-backup", path: mismatchTarget, accounts: ["101"] });
  guard.consume(mismatchPermit, "export-backup");
  await assert.rejects(() => executeExportBackup({
    backups, permit: mismatchPermit, password,
    options: { sessions: false, credentials: false, proxy: false, accounts: ["101", "103"] },
  }), (error) => {
    const failure = /** @type {any} */ (error);
    return failure.status === 403 && /другого состава/.test(failure.message);
  });
  await assert.rejects(() => access(mismatchTarget));

  const sessionTarget = join(directory, "group.session");
  const sessionPermit = guard.issue({
    action: "export-session", path: sessionTarget, accountId: "101,103", format: "session",
  });
  guard.consume(sessionPermit, "export-session");
  await assert.rejects(() => executeExportSession({
    backups, permit: sessionPermit, accountId: "101,103", format: "session",
  }), (error) => /** @type {any} */ (error).status === 400);
  await assert.rejects(() => access(sessionTarget));
});

test("there is no open HTTP group export route and no unprotected multi-account session download", async (t) => {
  const { directory } = await groupFixture(t);
  const desktopToken = "synthetic-desktop-token";
  const server = await startPlane({
    directory, assets: directory, port: 0, desktopToken,
    clientFactory: () => assert.fail("Group export HTTP check must not open Telegram"),
  });
  try {
    const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
    const origin = "http://127.0.0.1:" + port;
    const call = async (path, method = "POST", body) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          "X-Plane-Desktop": desktopToken, Origin: origin,
          ...(body !== undefined && { "Content-Type": "application/json" }),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get("content-disposition"), null, path);
      assert.equal(bytes.includes(Buffer.from("SQLite format 3")), false, path);
      assert.equal(bytes.includes(Buffer.from("PK\u0003\u0004")), false, path);
      assert.ok(response.status >= 400, `${method} ${path}: ${response.status}`);
    };
    await call("/api/accounts/101,103/backup/session");
    await call("/api/accounts/101/backup/session", "POST");
    await call("/api/accounts/backup/group", "POST", { ids: ["101", "103"], sessions: true });
    await call("/api/accounts/export", "POST", { ids: ["101", "103"], format: "session" });
    await call("/api/accounts/export", "GET");
    await call("/api/accounts/backup", "GET");
    await call("/api/accounts/101/backup/session", "GET");
  } finally {
    await server.shutdown();
  }
});
