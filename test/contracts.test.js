import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { schemaVersion } from "../migrations.js";
import { startPlane } from "../plane-server.js";
import { RequestError } from "../request-error.js";
import { inactiveSession } from "../session-health.js";
import {
  TelegramFailure, floodWait, interrupted, maxBatchNetworkFailures, pauseFailure, staleSession, temporaryFailure,
} from "../telegram-queue.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

async function eventually(check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await check();
    if (result) return result;
    await wait(10);
  }
  assert.fail("Timed out waiting for the synthetic operation");
}

test("error and schema DTO helpers keep stable codes, retry fields and cancellation reasons", () => {
  assert.equal(Number.isInteger(schemaVersion), true);
  assert.equal(schemaVersion >= 4, true);
  const plain = new RequestError(409, "fixture conflict");
  assert.equal(plain instanceof Error, true);
  assert.equal(plain.status, 409);
  assert.equal(plain.message, "fixture conflict");

  const detailed = new TelegramFailure(429, "FLOOD_WAIT", "fixture pause", {
    retryAt: 1_234, scope: "global", transient: true, resumeAfter: 5_678,
  });
  assert.equal(detailed instanceof RequestError, true);
  assert.deepEqual(
    { status: detailed.status, code: detailed.code, retryAt: detailed.retryAt, scope: detailed.scope,
      transient: detailed.transient, resumeAfter: detailed.resumeAfter, message: detailed.message },
    { status: 429, code: "FLOOD_WAIT", retryAt: 1_234, scope: "global", transient: true, resumeAfter: 5_678,
      message: "fixture pause" },
  );
  const defaults = new TelegramFailure(502, "NETWORK_UNAVAILABLE", "fixture network");
  assert.deepEqual(
    { retryAt: defaults.retryAt, scope: defaults.scope, transient: defaults.transient, resumeAfter: defaults.resumeAfter },
    { retryAt: null, scope: null, transient: false, resumeAfter: undefined },
  );
  assert.equal(interrupted().status, 409);
  assert.equal(interrupted().code, "CANCELLED");
  assert.equal(staleSession().status, 409);
  assert.equal(staleSession().code, "SESSION_CHANGED");
  assert.equal(maxBatchNetworkFailures, 3);

  const paused = pauseFailure({ scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: 9_999 });
  assert.equal(paused.status, 429);
  assert.equal(paused.code, "FLOOD_WAIT_UNKNOWN");
  assert.equal(paused.retryAt, null);
  assert.equal(paused.scope, "global");
  assert.equal(paused.resumeAfter, 9_999);
  const duplicated = pauseFailure({ scope: "key", code: "AUTH_KEY_DUPLICATED", retryAt: null });
  assert.equal(duplicated.status, 401);
  assert.equal(duplicated.scope, "session");

  assert.deepEqual(floodWait({ code: 420, text: "FLOOD_WAIT" }, 100), {
    code: "FLOOD_WAIT_UNKNOWN", retryAt: null, scope: "global",
  });
  assert.deepEqual(floodWait({ code: 420, text: "FLOOD_WAIT_7" }, 100), {
    code: "FLOOD_WAIT", retryAt: 7_100, scope: "global",
  });
  assert.equal(floodWait({ code: 400, text: "BAD_REQUEST" }, 100), null);
  assert.equal(temporaryFailure({ code: "ECONNRESET" }), true);
  assert.equal(temporaryFailure({ code: 503 }), true);
  assert.equal(temporaryFailure({ name: "TimeoutError" }), true);
  assert.equal(temporaryFailure({ code: 400 }), false);
  assert.deepEqual(inactiveSession({ code: "SESSION_REVOKED" }), {
    state: "inactive", code: "SESSION_REVOKED", reason: "Сессия отозвана в Telegram. Войдите заново.",
  });
});

test("local API returns typed DTO envelopes and cancels active refresh work with CANCELLED", async (t) => {
  /** @type {Awaited<ReturnType<typeof startPlane>> | undefined} */
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.save({ id: "101", name: "Fixture account" }, writeStringSession(fixtureSession(1)), { twoFactor: 123 });
  } finally {
    store.close();
  }
  const calls = [];
  let started = false;
  let sdkAborted = false;
  const clientFactory = () => {
    let session;
    return {
      async importSession(value) {
        session = typeof value === "string" ? value : writeStringSession(value);
      },
      async exportSession() {
        return typeof session === "string" ? session : writeStringSession(session ?? fixtureSession(1));
      },
      async destroy() {
        calls.push("close");
      },
      withParams(options) {
        assert.equal(options.abortSignal instanceof AbortSignal, true);
        return {
          getMe() {
            calls.push("getMe");
            started = true;
            return new Promise((_, reject) => {
              options.abortSignal.addEventListener("abort", () => {
                sdkAborted = true;
                reject(options.abortSignal.reason);
              }, { once: true });
            });
          },
        };
      },
    };
  };
  const desktopToken = "fixture-desktop-token";
  server = await startPlane({
    directory, assets: directory, port: 0, desktopToken, clientFactory,
    queueOptions: { now: () => 1_000, jitter: () => 0, wait: async (ms) => { await wait(ms); } },
  });

  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  assert.equal(typeof port, "number");
  const origin = `http://127.0.0.1:${port}`;
  /** @param {string} path @param {{ method?: string, data?: any, headers?: Record<string, string> }} [options] */
  async function api(path, { method = "GET", data, headers = {} } = {}) {
    const response = await fetch(`${origin}/api/${path}`, {
      method,
      headers: {
        Origin: origin, "X-Plane-Desktop": desktopToken,
        ...(data !== undefined && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const body = response.status === 204 ? undefined : await response.json();
    return { status: response.status, body };
  }

  const config = await api("config");
  assert.equal(config.status, 200);
  assert.deepEqual(Object.keys(config.body).sort(), ["configured", "locale", "pause", "version"]);
  assert.equal(typeof config.body.configured, "boolean");
  assert.equal(config.body.pause, null);
  const accounts = await api("accounts");
  assert.equal(accounts.status, 200);
  assert.equal(accounts.body.length, 1);
  assert.deepEqual(Object.keys(accounts.body[0]).filter((key) =>
    ["id", "name", "freshness", "sessionHealth", "tags", "favorite", "notes", "premiumEndsOn", "premiumEndsOnSource"]
      .includes(key)).sort(), ["favorite", "freshness", "id", "name", "notes", "premiumEndsOn", "premiumEndsOnSource", "sessionHealth", "tags"]);

  for (const [path, options, status] of /** @type {Array<[string, any, number]>} */ ([
    ["accounts/999/login-history", {}, 404],
    ["accounts/refresh", { method: "POST", data: { fields: ["unknown"] } }, 400],
    ["accounts/101/premium-end", { method: "POST", data: { date: "2026-02-30" } }, 400],
  ])) {
    const error = await api(path, /** @type {any} */ (options));
    assert.equal(error.status, status);
    assert.equal(typeof error.body.error, "string");
    assert.equal(error.body.code, error.body.error);
    assert.deepEqual(error.body.params, {});
  }

  const startedJob = await api("accounts/refresh", { method: "POST", data: { ids: ["101"], fields: ["profile"] } });
  assert.equal(startedJob.status, 202);
  assert.equal(typeof startedJob.body.id, "string");
  assert.equal(startedJob.body.done, false);
  await eventually(() => started);
  const cancelled = await api(`accounts/refresh/${startedJob.body.id}`, { method: "DELETE" });
  assert.equal(cancelled.status, 200);
  const done = await eventually(async () => {
    const { body } = await api(`accounts/refresh/${startedJob.body.id}`);
    return body.done ? body : null;
  });
  assert.deepEqual(done.results, [{
    id: "101", state: "skipped", code: "CANCELLED", reason: "CANCELLED",
    scope: null, retryAt: null, lastSuccessAt: null,
  }]);
  await eventually(() => sdkAborted && calls.includes("close"));
  assert.equal(calls.includes("getMe"), true);
});
