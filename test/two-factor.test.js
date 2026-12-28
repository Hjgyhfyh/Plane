import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import Database from "better-sqlite3";
import { readStringSession, writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { startPlane } from "../plane-server.js";
import { parseTwoFactorRequest, twoFactorLimits, twoFactorStatusFrom } from "../two-factor.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

function databaseContents(directory) {
  const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all();
    return tables.map((table) =>
      JSON.stringify(db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all())).join("\n");
  } finally {
    db.close();
  }
}

/**
 * @param {import("node:http").Server} server
 * @param {string} path
 * @param {{method?: string, data?: any}} [options]
 */
async function requestApi(server, path, { method = "GET", data } = {}) {
  const origin = "http://127.0.0.1:" + /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const response = await fetch(origin + "/api/" + path, {
    method,
    headers: { Origin: origin, ...(data !== undefined && { "Content-Type": "application/json" }) },
    body: data !== undefined ? JSON.stringify(data) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

/** @param {any} state */
function fakeTwoFactorClient(state) {
  return () => {
    let session;
    return {
      async importSession(value) {
        session = typeof value === "string" ? readStringSession(value) : value;
      },
      async exportSession() {
        return writeStringSession(session ?? fixtureSession());
      },
      async destroy() {
        state.closes++;
      },
      withParams(options) {
        assert.equal(options.floodSleepThreshold, 0);
        assert.equal(options.maxRetryCount, 0);
        return {
          async call({ _ }) {
            options.abortSignal.throwIfAborted();
            state.calls.push(_);
            if (_ !== "account.getPassword") throw new Error("Unexpected RPC call: " + _);
            return {
              _: "account.password",
              hasPassword: state.hasPassword,
              hint: state.hint,
              hasRecovery: state.hasRecovery,
              srpB: new Uint8Array([1, 2, 3]),
              srpId: 42,
              newAlgo: { _: "passwordKdfAlgoUnknown" },
            };
          },
          async enableCloudPassword(params) {
            options.abortSignal.throwIfAborted();
            state.calls.push("enableCloudPassword");
            state.operations.push({ method: "enable", params });
            if (state.hasPassword) throw new Error("Cloud password is already enabled");
            state.hasPassword = true;
            state.hint = params.hint ?? "";
          },
          async changeCloudPassword(params) {
            options.abortSignal.throwIfAborted();
            state.calls.push("changeCloudPassword");
            if (state.srpInvalid) {
              throw Object.assign(new Error("SRP_ID_INVALID"), { code: 400, text: "SRP_ID_INVALID" });
            }
            if (params.currentPassword !== state.currentPassword) {
              throw Object.assign(new Error("PASSWORD_HASH_INVALID"), { code: 400, text: "PASSWORD_HASH_INVALID" });
            }
            state.operations.push({ method: "change", params });
            state.hint = params.hint ?? "";
          },
          async removeCloudPassword(password) {
            options.abortSignal.throwIfAborted();
            state.calls.push("removeCloudPassword");
            if (state.srpInvalid) {
              throw Object.assign(new Error("SRP_ID_INVALID"), { code: 400, text: "SRP_ID_INVALID" });
            }
            if (password !== state.currentPassword) {
              throw Object.assign(new Error("PASSWORD_HASH_INVALID"), { code: 400, text: "PASSWORD_HASH_INVALID" });
            }
            state.operations.push({ method: "remove", params: { password } });
            state.hasPassword = false;
            state.hint = "";
          },
        };
      },
    };
  };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {{hasPassword?: boolean, hint?: string, hasRecovery?: boolean, credentials?: boolean}} [options]
 */
async function setup(t, { hasPassword = false, hint = "", hasRecovery = false, credentials = true } = {}) {
  /** @type {Awaited<ReturnType<typeof startPlane>>} */
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    if (credentials) store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.save({
      id: "101", name: "Synthetic 2FA", twoFactor: hasPassword, sessionHealth: { state: "active", checkedAt: 123 },
    }, writeStringSession(fixtureSession(1)), { twoFactor: 123 });
  } finally {
    store.close();
  }
  const state = {
    hasPassword, hint, hasRecovery, closes: 0, calls: [], operations: [],
    currentPassword: "old-synthetic-pass", srpInvalid: false,
  };
  server = await startPlane({ directory, assets: directory, port: 0, clientFactory: fakeTwoFactorClient(state) });
  const api = (path, options) => requestApi(server, path, options);
  return { directory, state, api };
}

test("two-factor request parsing and status conversion enforce limits and strip sensitive fields", () => {
  assert.deepEqual(parseTwoFactorRequest({ action: "enable", password: "12345678" }), {
    ok: true, value: { action: "enable", password: "12345678", hint: "" },
  });
  assert.deepEqual(parseTwoFactorRequest({ action: "enable", password: "12345678", hint: "  pet name  " }), {
    ok: true, value: { action: "enable", password: "12345678", hint: "pet name" },
  });
  assert.equal(parseTwoFactorRequest({ action: "enable", password: "😀".repeat(twoFactorLimits.minPasswordLength) }).ok, true);
  assert.equal(parseTwoFactorRequest({ action: "enable", password: "😀".repeat(65) }).code, "TWO_FACTOR_PASSWORD_LONG");
  assert.deepEqual(parseTwoFactorRequest({ action: "change", password: "new-password", currentPassword: "old-password" }), {
    ok: true, value: { action: "change", password: "new-password", currentPassword: "old-password", hint: "" },
  });
  assert.deepEqual(parseTwoFactorRequest({ action: "remove", currentPassword: "old-password", password: "ignored" }), {
    ok: true, value: { action: "remove", currentPassword: "old-password" },
  });
  assert.equal(parseTwoFactorRequest({ action: "remove" }).code, "PASSWORD_INPUT_REQUIRED");
  assert.deepEqual(parseTwoFactorRequest({ action: "remove", currentPassword: "a".repeat(1025) }), {
    ok: false, code: "PASSWORD_TOO_LONG", params: { max: twoFactorLimits.maxCurrentPasswordBytes },
  });
  assert.deepEqual(parseTwoFactorRequest({ action: "enable", password: "1234567" }), {
    ok: false, code: "TWO_FACTOR_PASSWORD_SHORT", params: { min: twoFactorLimits.minPasswordLength },
  });
  assert.equal(parseTwoFactorRequest({ action: "disable", password: "12345678" }).code, "TWO_FACTOR_ACTION_INVALID");
  assert.equal(parseTwoFactorRequest(null).code, "TWO_FACTOR_ACTION_INVALID");
  assert.equal(parseTwoFactorRequest({ action: "enable" }).code, "TWO_FACTOR_PASSWORD_REQUIRED");
  assert.equal(parseTwoFactorRequest({ action: "enable", password: 12345678 }).code, "TWO_FACTOR_PASSWORD_REQUIRED");
  assert.equal(parseTwoFactorRequest({ action: "change", password: "12345678" }).code, "PASSWORD_INPUT_REQUIRED");
  assert.deepEqual(parseTwoFactorRequest({ action: "change", password: "12345678", currentPassword: "a".repeat(1025) }), {
    ok: false, code: "PASSWORD_TOO_LONG", params: { max: twoFactorLimits.maxCurrentPasswordBytes },
  });
  assert.equal(parseTwoFactorRequest({ action: "enable", password: "12345678", hint: 5 }).code, "TWO_FACTOR_HINT_INVALID");
  assert.equal(parseTwoFactorRequest({ action: "enable", password: "12345678", hint: "h".repeat(65) }).code, "TWO_FACTOR_HINT_LONG");
  assert.equal(parseTwoFactorRequest({ action: "enable", password: "12345678", hint: "h".repeat(64) }).ok, true);

  assert.deepEqual(twoFactorStatusFrom({
    _: "account.password", hasPassword: true, hint: "pet", hasRecovery: true, srpB: new Uint8Array([1]), srpId: 7,
  }), { enabled: true, hint: "pet", hasRecovery: true });
  assert.deepEqual(twoFactorStatusFrom({ hasPassword: false }), { enabled: false, hint: "", hasRecovery: false });
  assert.deepEqual(twoFactorStatusFrom(null), { enabled: false, hint: "", hasRecovery: false });
});

test("reports live 2FA status without leaking SRP data or persisting anything", async (t) => {
  const plane = await setup(t, { hasPassword: true, hint: "Synthetic hint", hasRecovery: true });
  const result = await plane.api("accounts/101/two-factor");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { enabled: true, hint: "Synthetic hint", hasRecovery: true });
  assert.deepEqual(plane.state.calls, ["account.getPassword"]);
  assert.doesNotMatch(databaseContents(plane.directory), /Synthetic hint|srpB|old-synthetic-pass/);
});

test("enables 2FA with password validation, updates the stored profile and never persists secrets", async (t) => {
  const plane = await setup(t);
  const enable = (body) => plane.api("accounts/101/two-factor", { method: "POST", data: body });

  const invalid = await enable({ action: "enable", password: "short" });
  assert.equal(invalid.status, 400);
  assert.deepEqual(invalid.body, { error: "TWO_FACTOR_PASSWORD_SHORT", code: "TWO_FACTOR_PASSWORD_SHORT", params: { min: 8 } });
  assert.deepEqual(plane.state.calls, [], "Invalid input must not open a Telegram client");

  const hint = "  pet name  ";
  const password = "synthetic-2fa-pass-123";
  const enabled = await enable({ action: "enable", password, hint });
  assert.equal(enabled.status, 200);
  assert.deepEqual(enabled.body, { enabled: true, hint: "pet name", hasRecovery: false });
  assert.deepEqual(plane.state.calls, ["account.getPassword", "enableCloudPassword"]);
  assert.deepEqual(plane.state.operations, [{
    method: "enable", params: { password, hint: "pet name" },
  }]);

  const profiles = await plane.api("accounts");
  assert.equal(profiles.status, 200);
  assert.equal(profiles.body[0].twoFactor, true);
  assert.ok(profiles.body[0].freshness.twoFactor > 0);
  assert.equal((await plane.api("accounts/101/two-factor")).body.enabled, true);

  const again = await enable({ action: "enable", password });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "TWO_FACTOR_ALREADY_ENABLED");
  assert.equal(plane.state.operations.length, 1);

  const contents = databaseContents(plane.directory);
  assert.doesNotMatch(contents, new RegExp(password));
  assert.doesNotMatch(contents, /pet name/);
});

test("changes 2FA password with the current password and maps Telegram errors", async (t) => {
  const plane = await setup(t, { hasPassword: true, hint: "Old hint" });
  const change = (body) => plane.api("accounts/101/two-factor", { method: "POST", data: body });

  const validations = [
    [{ action: "change", password: "new-synthetic-pass" }, "PASSWORD_INPUT_REQUIRED"],
    [{ action: "change", currentPassword: plane.state.currentPassword, password: "1234567" }, "TWO_FACTOR_PASSWORD_SHORT"],
    [{ action: "change", currentPassword: plane.state.currentPassword, password: "new-synthetic-pass", hint: "h".repeat(65) }, "TWO_FACTOR_HINT_LONG"],
  ];
  for (const [body, code] of validations) {
    const result = await change(body);
    assert.equal(result.status, 400);
    assert.equal(result.body.code, code);
  }
  assert.deepEqual(plane.state.calls, []);

  const wrong = await change({ action: "change", currentPassword: "wrong-password", password: "new-synthetic-pass" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, "PASSWORD_INVALID");
  assert.equal(plane.state.hint, "Old hint");

  plane.state.srpInvalid = true;
  const retry = await change({ action: "change", currentPassword: plane.state.currentPassword, password: "new-synthetic-pass" });
  assert.equal(retry.status, 409);
  assert.equal(retry.body.code, "TWO_FACTOR_RETRY");
  plane.state.srpInvalid = false;

  const oldPassword = plane.state.currentPassword;
  const newPassword = "new-synthetic-pass-456";
  const changed = await change({ action: "change", currentPassword: oldPassword, password: newPassword, hint: "  New hint " });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body, { enabled: true, hint: "New hint", hasRecovery: false });
  assert.equal(plane.state.hint, "New hint");
  assert.deepEqual(plane.state.operations.at(-1), {
    method: "change", params: { currentPassword: oldPassword, newPassword, hint: "New hint" },
  });
  assert.equal((await plane.api("accounts/101/two-factor")).body.hint, "New hint");

  const contents = databaseContents(plane.directory);
  assert.doesNotMatch(contents, new RegExp(oldPassword));
  assert.doesNotMatch(contents, new RegExp(newPassword));
  assert.doesNotMatch(contents, /New hint/);
});

test("disables 2FA with the current password and clears stored state", async (t) => {
  const plane = await setup(t, { hasPassword: true, hint: "Old hint" });
  const remove = (body) => plane.api("accounts/101/two-factor", { method: "POST", data: body });

  const missing = await remove({ action: "remove" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, "PASSWORD_INPUT_REQUIRED");
  assert.deepEqual(plane.state.calls, []);

  const wrong = await remove({ action: "remove", currentPassword: "wrong-password" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, "PASSWORD_INVALID");
  assert.equal(plane.state.hasPassword, true);
  assert.deepEqual(plane.state.operations, []);

  const oldPassword = plane.state.currentPassword;
  const removed = await remove({ action: "remove", currentPassword: oldPassword });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body, { enabled: false, hint: "", hasRecovery: false });
  assert.equal(plane.state.hasPassword, false);
  assert.equal(plane.state.hint, "");
  assert.deepEqual(plane.state.operations, [{ method: "remove", params: { password: oldPassword } }]);
  assert.deepEqual(plane.state.calls, ["account.getPassword", "removeCloudPassword", "account.getPassword", "removeCloudPassword"]);

  const profiles = await plane.api("accounts");
  assert.equal(profiles.body[0].twoFactor, false);
  assert.ok(profiles.body[0].freshness.twoFactor > 0);
  assert.deepEqual((await plane.api("accounts/101/two-factor")).body, { enabled: false, hint: "", hasRecovery: false });

  const again = await remove({ action: "remove", currentPassword: oldPassword });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "TWO_FACTOR_NOT_ENABLED");
  assert.equal(plane.state.operations.length, 1);
  assert.doesNotMatch(databaseContents(plane.directory), new RegExp(oldPassword));
});

test("rejects changing password when 2FA is off and requires credentials", async (t) => {
  const disabled = await setup(t);
  const change = await disabled.api("accounts/101/two-factor", {
    method: "POST", data: { action: "change", currentPassword: "any-password", password: "new-synthetic-pass" },
  });
  assert.equal(change.status, 409);
  assert.equal(change.body.code, "TWO_FACTOR_NOT_ENABLED");
  const disable = await disabled.api("accounts/101/two-factor", {
    method: "POST", data: { action: "remove", currentPassword: "any-password" },
  });
  assert.equal(disable.status, 409);
  assert.equal(disable.body.code, "TWO_FACTOR_NOT_ENABLED");
  assert.deepEqual(disabled.state.operations, []);

  const missing = await disabled.api("accounts/999/two-factor");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "LOCAL_SESSION_NOT_FOUND");
  const invalid = await disabled.api("accounts/not-an-id/two-factor");
  assert.equal(invalid.status, 404);
  assert.equal(invalid.body.code, "ACCOUNT_NOT_FOUND");

  const noCredentials = await setup(t, { credentials: false });
  const blocked = await noCredentials.api("accounts/101/two-factor");
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.code, "CREDENTIALS_MISSING");
  const blockedWrite = await noCredentials.api("accounts/101/two-factor", {
    method: "POST", data: { action: "enable", password: "synthetic-pass" },
  });
  assert.equal(blockedWrite.status, 503);
  assert.equal(blockedWrite.body.code, "CREDENTIALS_MISSING");
});
