import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import yauzl from "yauzl";
import {
  createDiagnostics, diagnosticFields, diagnosticNotification, diagnosticsLimits, scrubSensitiveText,
} from "../diagnostics.js";
import { createReleaseChecker } from "../desktop/releases.mjs";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, temporaryDirectory } from "./fixtures.js";

const canaries = {
  phone: "+79991234567",
  telegramId: "777000123",
  username: "@synthetic_private_user",
  message: "Synthetic private message text 42",
  proxy: "socks5://proxyuser:SuperSecretProxyPass@192.0.2.10:1080",
  vless: "vless://11111111-2222-4333-8444-555555555555@192.0.2.20:443?security=reality&sid=Sup3rS3cret",
  proxySecret: "SuperSecretProxyPass",
  apiHash: "0123456789abcdef0123456789abcdef",
  key: "test-only-auth-key-canary",
  windowsPath: "C:\\Users\\Alice\\AppData\\Local\\Plane\\accounts.sqlite",
  rawError: "Error: AUTH_FAILED for +79991234567 at C:\\Users\\Alice\\secret",
  header: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret",
  bearer: "eyJhbGciOiJIUzI1NiJ9.secret",
  photo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
};

const allCanaries = [
  canaries.phone, canaries.telegramId, canaries.username, canaries.message, canaries.proxy, canaries.vless,
  canaries.proxySecret, canaries.apiHash, canaries.key, canaries.windowsPath, canaries.rawError, canaries.header,
  canaries.bearer, canaries.photo,
];

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fieldSet = new Set(diagnosticFields);

function assertNoCanaries(text, label) {
  for (const canary of allCanaries) {
    assert.equal(text.includes(canary), false, `${label} leaked a control string`);
  }
}

function assertWhitelisted(entry) {
  assert.ok(Object.keys(entry).every((key) => fieldSet.has(key)));
  assert.equal(uuidPattern.test(entry.operationId), true);
  assert.equal(Number.isSafeInteger(entry.timestamp), true);
}

async function unzip(buffer) {
  const archive = await yauzl.fromBufferPromise(buffer, { validateEntrySizes: true });
  const files = {};
  for await (const entry of archive.eachEntry()) {
    const stream = await archive.openReadStreamPromise(entry);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    files[entry.fileName] = Buffer.concat(chunks);
  }
  return files;
}

test("diagnostic journal stores only whitelisted fields and rejects secret-bearing input", async (t) => {
  const directory = await temporaryDirectory(t);
  const now = Date.now();
  const diagnostics = createDiagnostics({ directory, version: "1.2.3", now: () => now });
  const entry = diagnostics.record({
    module: "telegram", event: "PROFILE_REFRESH", result: "OK", count: 3, durationMs: 42,
  });
  assert.ok(entry);
  assertWhitelisted(entry);
  assert.deepEqual(Object.keys(entry).sort(), [
    "count", "durationMs", "event", "module", "operationId", "result", "timestamp", "version",
  ]);
  assert.equal(entry.version, "1.2.3");
  assert.equal(entry.module, "telegram");
  assert.equal(entry.event, "PROFILE_REFRESH");
  assert.equal(entry.result, "OK");
  assert.equal(entry.count, 3);
  assert.equal(entry.durationMs, 42);
  assert.equal(entry.timestamp, now);

  const fixedId = "123e4567-e89b-42d3-a456-426614174000";
  const correlated = diagnostics.record({
    module: "updates", event: "UPDATE_CHECK", result: "OK", operationId: fixedId.toUpperCase(),
  });
  assert.equal(correlated.operationId, fixedId);
  assert.equal("durationMs" in correlated, false);
  assert.equal("count" in correlated, false);

  const attempts = [
    { module: canaries.message, event: "PROFILE_REFRESH", result: "OK" },
    { module: "telegram", event: canaries.message, result: "OK" },
    { module: "telegram", event: "PROFILE_REFRESH", result: canaries.phone },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", operationId: canaries.telegramId },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", operationId: canaries.phone },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", operationId: canaries.key },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", durationMs: Number(canaries.telegramId) },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", durationMs: canaries.phone },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", count: Number(canaries.telegramId) },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", count: canaries.telegramId },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", durationMs: -1 },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", count: 1.5 },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", error: canaries.rawError },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", phone: canaries.phone },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", message: canaries.message },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", headers: canaries.header },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", proxy: canaries.proxy },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", path: canaries.windowsPath },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", photo: canaries.photo },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", timestamp: "2026-01-01" },
    { module: "telegram", event: "PROFILE_REFRESH", result: "OK", version: canaries.key },
    null, undefined, "telegram", [], 7,
  ];
  for (const attempt of attempts) assert.equal(diagnostics.record(attempt), null);

  const logDirectory = join(directory, "diagnostics");
  const files = await readdir(logDirectory);
  assert.deepEqual(files, ["plane.jsonl"]);
  const raw = await readFile(join(logDirectory, "plane.jsonl"), "utf8");
  assert.equal(raw.trim().split("\n").length, 2);
  assertNoCanaries(raw, "journal");
  for (const line of raw.trim().split("\n")) {
    const parsed = JSON.parse(line);
    assertWhitelisted(parsed);
    assert.ok(Object.keys(parsed).every((key) => fieldSet.has(key)));
  }
  assert.equal(diagnostics.read().total, 2);
  assert.deepEqual(diagnostics.read().entries[0], entry);

  const maliciousVersionDirectory = join(directory, "malicious-version");
  const fallback = createDiagnostics({ directory: maliciousVersionDirectory, version: canaries.proxy, now: () => now });
  const fallbackEntry = fallback.record({ module: "service", event: "SERVICE_START", result: "OK", count: 1 });
  assert.match(fallbackEntry.version, /^\d+\.\d+\.\d+/);
  assert.equal(fallbackEntry.version.includes(canaries.proxySecret), false);
  assertNoCanaries(await readFile(join(maliciousVersionDirectory, "diagnostics", "plane.jsonl"), "utf8"), "fallback journal");

  const scrubbed = scrubSensitiveText([
    canaries.rawError, canaries.proxy, canaries.vless, canaries.windowsPath, canaries.apiHash,
    canaries.header, canaries.phone, canaries.photo,
  ].join(" | "));
  for (const secret of [
    canaries.phone, canaries.proxy, canaries.vless, canaries.proxySecret, canaries.windowsPath,
    canaries.apiHash, canaries.bearer, canaries.photo,
  ]) {
    assert.equal(scrubbed.includes(secret), false, "scrubber left a credential-like control string");
  }

  const notice = diagnosticNotification(entry);
  assert.deepEqual(notice, { title: "Plane", body: "Событие диагностики: telegram · PROFILE_REFRESH · OK" });
  for (const hostile of [
    { ...entry, module: canaries.message, event: canaries.phone, result: canaries.key },
    { ...entry, error: canaries.rawError, proxy: canaries.proxy, message: canaries.message },
    canaries.message, null,
  ]) {
    const safeNotice = diagnosticNotification(hostile);
    assertNoCanaries(JSON.stringify(safeNotice), "notification");
  }
});

test("support archive re-validates journal lines and contains no paths, secrets or network upload", async (t) => {
  const directory = await temporaryDirectory(t);
  const now = Date.now();
  const diagnostics = createDiagnostics({ directory, version: "1.2.3", now: () => now });
  diagnostics.record({ module: "service", event: "SERVICE_START", result: "OK", count: 1 });
  diagnostics.record({ module: "updates", event: "UPDATE_CHECK", result: "OK", count: 2, durationMs: 17 });
  const logFile = join(directory, "diagnostics", "plane.jsonl");
  await appendFile(logFile, [
    JSON.stringify({
      timestamp: now, version: "1.2.3", module: "telegram", event: "PROFILE_REFRESH", result: "OK",
      operationId: "123e4567-e89b-42d3-a456-426614174000", error: canaries.rawError, phone: canaries.phone,
    }),
    JSON.stringify({
      timestamp: now, version: "1.2.3", module: "telegram", event: "PROFILE_REFRESH", result: "OK",
      operationId: canaries.telegramId,
    }),
    `{"timestamp":${now},"raw":"${canaries.rawError}","proxy":"${canaries.proxy}"}`,
    `broken ${canaries.message}`,
  ].join("\n") + "\n");

  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("diagnostics must not use the network"); };
  try {
    const view = diagnostics.read();
    assert.equal(view.total, 2);
    assert.deepEqual(view.entries.map(({ event }) => event), ["SERVICE_START", "UPDATE_CHECK"]);
    const archive = await diagnostics.archive();
    const files = await unzip(archive.buffer);
    assert.deepEqual(Object.keys(files).sort(), ["diagnostics.jsonl", "manifest.json"]);
    const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
    assert.equal(manifest.product, "Plane");
    assert.equal(manifest.automaticUpload, false);
    assert.equal(manifest.localOnly, true);
    assert.equal(manifest.entries, 2);
    assert.equal(manifest.version, "1.2.3");
    assert.deepEqual(manifest.fields, [...diagnosticFields]);
    assert.equal(uuidPattern.test(manifest.operationId), true);
    assert.equal(archive.entryCount, 2);
    assertNoCanaries(files["manifest.json"].toString("utf8"), "manifest");
    const journal = files["diagnostics.jsonl"].toString("utf8");
    assertNoCanaries(journal, "archive journal");
    const entries = journal.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      assertWhitelisted(entry);
      assert.ok(Object.keys(entry).every((key) => fieldSet.has(key)));
    }
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("journal rotates to at most three bounded files and expires old entries after seven days", async (t) => {
  assert.equal(diagnosticsLimits.maxFiles, 3);
  assert.equal(diagnosticsLimits.maxBytes, 1024 * 1024);
  assert.equal(diagnosticsLimits.retentionDays, 7);

  const directory = await temporaryDirectory(t);
  let clock = Date.now();
  const diagnostics = createDiagnostics({
    directory, version: "1.2.3", now: () => clock, maxFiles: 3, maxBytes: 300,
  });
  for (let count = 1; count <= 5; count++) {
    assert.ok(diagnostics.record({ module: "accounts", event: "ACCOUNT_IMPORT", result: "OK", count }));
  }
  const logDirectory = join(directory, "diagnostics");
  const files = (await readdir(logDirectory)).sort();
  assert.deepEqual(files, ["plane.1.jsonl", "plane.2.jsonl", "plane.jsonl"]);
  for (const file of files) assert.ok((await stat(join(logDirectory, file))).size <= 300);
  const rotated = diagnostics.read();
  assert.equal(rotated.total, 3);
  assert.deepEqual(rotated.entries.map(({ count }) => count), [3, 4, 5]);
  const raw = (await Promise.all(files.map((file) => readFile(join(logDirectory, file), "utf8")))).join("");
  assert.equal(raw.includes("operationId"), true);

  clock += 7 * 24 * 60 * 60_000 + 1_000;
  const expired = diagnostics.read();
  assert.equal(expired.total, 0);
  assert.deepEqual(expired.entries, []);
  assert.deepEqual(await readdir(logDirectory), []);
  const fresh = diagnostics.record({ module: "accounts", event: "ACCOUNT_IMPORT", result: "OK", count: 1 });
  assert.equal(fresh.timestamp, clock);
  assert.equal(diagnostics.read().total, 1);
});

test("local diagnostics API and archive are local-only and never store Telegram credentials", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const desktopToken = "synthetic-diagnostics-token";
  server = await startPlane({
    directory, assets: directory, port: 0, desktopToken, version: "1.2.3",
    clientFactory: () => assert.fail("This test must never open a Telegram client"),
  });
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const origin = `http://127.0.0.1:${port}`;
  const headers = { "X-Plane-Desktop": desktopToken };
  /** @param {string} path @param {{ method?: string, body?: any, extra?: Record<string, string> }} [options] */
  const call = (path, { method = "GET", body, extra = {} } = {}) => fetch(origin + "/api/" + path, {
    method,
    headers: {
      ...headers, Origin: origin, ...(body !== undefined && { "Content-Type": "application/json" }), ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  assert.equal((await fetch(origin + "/api/diagnostics")).status, 403);
  assert.equal((await fetch(origin + "/api/diagnostics", { headers: { ...headers, Origin: "http://example.test" } })).status, 403);
  const empty = await (await call("diagnostics")).json();
  assert.equal(empty.entries.length, 1);
  assert.equal(empty.entries[0].event, "SERVICE_START");
  assert.equal(empty.entries[0].module, "service");
  assert.equal(empty.entries[0].version, "1.2.3");
  assert.deepEqual(empty.limits, { maxFiles: 3, maxBytes: 1024 * 1024, retentionDays: 7 });

  assert.equal((await call("preferences/language", { method: "POST", body: { locale: "en" } })).status, 204);
  assert.equal((await call("config", { method: "POST", body: fixtureCredentials })).status, 200);
  const view = await (await call("diagnostics")).json();
  assert.deepEqual(view.entries.map(({ event }) => event), ["SERVICE_START", "LANGUAGE_CHANGE", "CONFIG_SAVE"]);
  for (const entry of view.entries) assertWhitelisted(entry);
  const rawLog = await readFile(join(directory, "diagnostics", "plane.jsonl"), "utf8");
  for (const forbidden of [fixtureCredentials.apiHash, fixtureCredentials.apiId, "locale", "apiId", "apiHash"]) {
    assert.equal(rawLog.includes(forbidden), false, `journal stored ${forbidden}`);
  }
  assertNoCanaries(rawLog, "server journal");

  const archiveResponse = await call("diagnostics/archive");
  assert.equal(archiveResponse.status, 200);
  assert.equal(archiveResponse.headers.get("content-type"), "application/zip");
  assert.match(archiveResponse.headers.get("content-disposition"), /^attachment; filename="plane-diagnostics-[0-9a-f]{8}\.zip"$/);
  const archiveFiles = await unzip(Buffer.from(await archiveResponse.arrayBuffer()));
  const manifest = JSON.parse(archiveFiles["manifest.json"].toString("utf8"));
  assert.equal(manifest.entries, 3);
  assert.equal(manifest.automaticUpload, false);
  const archiveJournal = archiveFiles["diagnostics.jsonl"].toString("utf8");
  assertNoCanaries(archiveJournal, "archive");
  assert.equal(archiveJournal.includes(fixtureCredentials.apiHash), false);
  assert.equal(archiveJournal.includes("locale"), false);

  const after = await (await call("diagnostics")).json();
  const archiveEvent = after.entries.at(-1);
  assert.equal(archiveEvent.event, "DIAGNOSTICS_ARCHIVE");
  assert.equal(archiveEvent.result, "OK");
  assert.equal(archiveEvent.count, 3);
  assert.equal(archiveEvent.operationId, manifest.operationId);
});

test("manual update checks log only event codes and counts, never URLs, release bodies or errors", async (t) => {
  const directory = await temporaryDirectory(t);
  const cacheFile = join(directory, "releases.json");
  const diagnostics = createDiagnostics({ directory, version: "1.2.3", now: () => Date.now() });
  const responses = [
    () => Response.json([{
      tag_name: "v1.2.0", draft: false, prerelease: false, published_at: "2026-01-02T10:00:00Z",
      body: canaries.message + " " + canaries.phone,
    }, {
      tag_name: "v1.1.0", draft: false, prerelease: false, published_at: "2026-01-01T10:00:00Z",
      body: canaries.proxy,
    }]),
    () => { throw new Error(canaries.rawError + " " + canaries.proxy); },
    () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
    () => Response.json({ message: canaries.message }),
  ];
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, diagnostics,
    fetcher: (url) => {
      assert.equal(String(url).includes(canaries.proxySecret), false);
      return responses.shift()();
    },
  });
  for (const expected of ["OK", "UNAVAILABLE", "LIMITED", "INVALID"]) {
    await checker.check();
    const entry = diagnostics.read().entries.at(-1);
    assert.equal(entry.module, "updates");
    assert.equal(entry.event, "UPDATE_CHECK");
    assert.equal(entry.result, expected);
    if (expected === "OK") assert.equal(entry.count, 2);
    else assert.equal(entry.count, 0);
    assert.equal(Number.isInteger(entry.durationMs), true);
    assertWhitelisted(entry);
  }
  const raw = await readFile(join(directory, "diagnostics", "plane.jsonl"), "utf8");
  assertNoCanaries(raw, "update diagnostics");
  assert.equal(raw.includes("github.com"), false);
  assert.equal(raw.includes("api.github.com"), false);
  assert.equal(raw.includes("v1.2.0"), false);
});

test("desktop and service wiring exposes local archive saving and ships the diagnostics module", async () => {
  const root = new URL("../", import.meta.url);
  const main = await readFile(new URL("desktop/main.mjs", root), "utf8");
  const preload = await readFile(new URL("desktop/preload.cjs", root), "utf8");
  const build = await readFile(new URL("desktop/build.mjs", root), "utf8");
  const stageFiles = await readFile(new URL("desktop/stage-files.mjs", root), "utf8");
  assert.match(main, /plane:save-diagnostics/);
  assert.match(main, /showSaveDialog/);
  assert.match(preload, /saveDiagnostics: \(\) => ipcRenderer\.invoke\("plane:save-diagnostics"\)/);
  assert.match(build, /import \{ stageFiles \} from "\.\/stage-files\.mjs"/);
  assert.match(stageFiles, /"diagnostics\.js"/);
});
