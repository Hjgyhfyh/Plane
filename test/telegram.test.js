import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { tl } from "@mtcute/core";
import { readStringSession, writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { startPlane } from "../plane-server.js";
import { createTelegramQueue, floodWait, interrupted } from "../telegram-queue.js";
import { fixtureCredentials, fixtureSession, sessionFile, temporaryDirectory } from "./fixtures.js";

async function eventually(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await check();
    if (result) return result;
    await wait(10);
  }
  assert.fail("Timed out waiting for the synthetic operation");
}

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
        async function run(method, standard) {
          options.abortSignal.throwIfAborted();
          calls.push(method);
          const mocked = intercept(method, options, id);
          return mocked === undefined ? standard : mocked;
        }
        return {
          getMe: () => run("getMe", { id, firstName: "Checked " + id, raw: {}, isPremium: false }),
          call: ({ _ }) => run(_, _ === "account.getPassword" ? { hasPassword: false }
            : { balance: { _: "starsAmount", amount: "20", nanos: 1 } }),
          getHistory: () => run("getHistory", []),
          sendCode: () => run("sendCode", { phoneCodeHash: "fixture-code-hash", type: "app" }),
          signIn: () => run("signIn", {}),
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
      }, writeStringSession(fixtureSession(number)), { twoFactor: 123 });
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
  async function api(path, { method = "GET", data, signal } = {}) {
    const origin = "http://127.0.0.1:" + server.address().port;
    const json = data !== undefined && !(data instanceof FormData);
    const response = await fetch(origin + "/api/" + path, {
      method, signal,
      headers: { Origin: origin, ...(json && { "Content-Type": "application/json" }) },
      body: json ? JSON.stringify(data) : data,
    });
    return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
  }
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
  const codes = await plane.api("accounts/101/login-messages", { method: "POST" });
  assert.equal(codes.status, 429);
  assert.equal(codes.body.retryAt, 1_900_000);
  assert.equal((await plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } })).status, 429);
  const form = new FormData();
  form.append("session", new Blob([sessionFile().buffer]), "fixture.session");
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
  assert.equal((await plane.api("accounts/" + current.id, { method: "DELETE" })).status, 204);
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
  assert.equal((await plane.done(stale.id)).results[0].state, "updated");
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
    form.append("session", new Blob([sessionFile().buffer]), "fixture.session");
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
    await assert.rejects(a, /отменена/);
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
