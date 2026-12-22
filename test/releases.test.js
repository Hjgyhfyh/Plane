import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createReleaseChecker } from "../desktop/releases.mjs";
import { temporaryDirectory } from "./fixtures.js";

const publishedAt = "2026-01-02T10:00:00Z";
const release = (tag_name, fields = {}) => ({
  tag_name, draft: false, prerelease: false, published_at: publishedAt, body: "", ...fields,
});

test("release status is offline and a manual check uses stable semantic versions with plain notes", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const now = () => Date.parse("2026-01-03T11:00:00Z");
  const requests = [];
  const note = '<img src="https://example.invalid/test">\n[Download](https://example.invalid/test)';
  const options = {
    currentVersion: "1.9.9", cacheFile, now,
    fetcher: async (url, init) => {
      requests.push({ url, init });
      return Response.json([
        release("v1.9.8"), release("v1.10.0", { body: note, html_url: "https://example.invalid/" }),
        release("v8.0.0-beta.1", { prerelease: true }), release("v9.0.0", { draft: true }),
        release("v7.0.0-rc.1"), release("continuous"), release("v6.0.0", { draft: true, published_at: null }),
        release(" v1.11.0 "), release("v1.11.1\n"), release("=1.11.2"),
      ]);
    },
  };
  const checker = createReleaseChecker(options);
  assert.deepEqual(await checker.status(), {
    currentVersion: "1.9.9", lastCheckedAt: null, availableVersion: null, releases: [],
  });
  assert.equal(requests.length, 0);
  const first = checker.check();
  assert.equal(checker.check(), first);
  const state = await first;
  assert.equal(state.availableVersion, "1.10.0");
  assert.equal(state.lastCheckedAt, now());
  assert.deepEqual(state.releases, [
    { version: "1.10.0", publishedAt: Date.parse(publishedAt), notes: note },
    { version: "1.9.8", publishedAt: Date.parse(publishedAt), notes: "" },
  ]);
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.url, "https://api.github.com/repos/Hjgyhfyh/Plane/releases?per_page=20");
  assert.equal(request.init.credentials, "omit");
  assert.equal(request.init.redirect, "error");
  assert.equal(new Headers(request.init.headers).has("Authorization"), false);

  const restarted = createReleaseChecker({ ...options, currentVersion: "1.10.0+build.2" });
  assert.deepEqual(await restarted.status(), { ...state, currentVersion: "1.10.0+build.2", availableVersion: null });
  const invalidCurrent = createReleaseChecker({ ...options, currentVersion: "development" });
  assert.deepEqual(await invalidCurrent.status(), { ...state, currentVersion: "development", availableVersion: null });
  assert.equal(requests.length, 1);
});

test("failed checks retain the last successful history and can be retried explicitly", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const responses = [
    () => Response.json([release("v1.1.0")]),
    () => { throw new Error("Synthetic network failure"); },
    () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
    () => Response.json({ message: "Unexpected data" }),
    () => new Response(Buffer.alloc(2 * 1024 * 1024 + 1)),
    () => Response.json([]),
  ];
  let time = 10;
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, now: () => time++, fetcher: async () => responses.shift()(),
  });
  const first = await checker.check();
  assert.equal(first.availableVersion, null);
  for (const error of ["unavailable", "limited", "invalid", "invalid"]) {
    assert.deepEqual(await checker.check(), { ...first, error });
  }
  assert.deepEqual(await checker.check(), {
    currentVersion: "1.1.0", availableVersion: null, lastCheckedAt: 11, releases: [],
  });
  await writeFile(cacheFile, "Invalid synthetic cache");
  const restarted = createReleaseChecker({ currentVersion: "1.1.0", cacheFile });
  assert.equal((await restarted.status()).lastCheckedAt, null);
});

test("the newest stable release remains available when pre-releases fill the recent history page", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const requests = [];
  let limited = false;
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile,
    fetcher: async (url) => {
      requests.push(new URL(url).pathname);
      if (url.endsWith("/latest")) {
        return limited ? new Response(null, { status: 429 }) : Response.json(release("v1.2.0"));
      }
      return Response.json(Array.from({ length: 20 }, (_, number) => release(`v2.0.0-rc.${number}`, { prerelease: true })));
    },
  });
  const found = await checker.check();
  assert.equal(found.availableVersion, "1.2.0");
  assert.deepEqual(found.releases.map(({ version }) => version), ["1.2.0"]);
  limited = true;
  assert.deepEqual(await checker.check(), { ...found, error: "limited" });
  const path = "/repos/Hjgyhfyh/Plane/releases";
  assert.deepEqual(requests, [path, `${path}/latest`, path, `${path}/latest`]);
});

test("rejects stable releases with a missing or invalid publication date and preserves the last success and disk cache", async (t) => {
  for (const [label, publishedAt, tag = "v1.3.0"] of /** @type {[string, any, string?][]} */ ([
    ["null", null], ["missing", undefined], ["empty", ""], ["unparseable", "not-a-date"],
    ["invalid month", "2026-13-01T10:00:00Z"], ["numeric", 12345],
    ["calendar rollover", "2026-02-31T10:00:00Z"], ["missing time", "2026-01-03"],
    ["invalid metadata on a non-semantic tag", null, "continuous"],
  ])) {
    const cacheFile = join(await temporaryDirectory(t), "releases.json");
    const responses = [
      () => Response.json([release("v1.2.0")]),
      () => Response.json([release(tag, { published_at: publishedAt })]),
    ];
    let time = 100;
    const checker = createReleaseChecker({
      currentVersion: "1.1.0", cacheFile, now: () => time++, fetcher: async () => responses.shift()(),
    });
    const baseline = await checker.check();
    assert.equal(baseline.availableVersion, "1.2.0");
    assert.equal(baseline.lastCheckedAt, 100);
    const cached = await readFile(cacheFile, "utf8");
    const before = await checker.status();
    assert.deepEqual(await checker.check(), { ...before, error: "invalid" }, label);
    assert.deepEqual(await checker.status(), before, label);
    assert.equal(await readFile(cacheFile, "utf8"), cached, label);
    const restarted = createReleaseChecker({ currentVersion: "1.1.0", cacheFile });
    assert.deepEqual(await restarted.status(), before, label);
  }
});

test("rejects mixed release documents with an invalid stable record without replacing history", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const responses = [
    () => Response.json([release("v1.2.0")]),
    () => Response.json([
      release("v1.5.0"),
      release("v1.4.0", { published_at: "not-a-date" }),
      release("v9.0.0-rc.1", { prerelease: true, published_at: "not-a-date" }),
    ]),
    () => Response.json([
      release("v1.6.0", { published_at: null }),
      release("v1.3.0"),
    ]),
  ];
  let time = 100;
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, now: () => time++, fetcher: async () => responses.shift()(),
  });
  const baseline = await checker.check();
  assert.equal(baseline.availableVersion, "1.2.0");
  const cached = await readFile(cacheFile, "utf8");
  const before = await checker.status();
  for (const _ of responses.slice(0, 2)) {
    assert.deepEqual(await checker.check(), { ...before, error: "invalid" });
    assert.deepEqual(await checker.status(), before);
    assert.equal(await readFile(cacheFile, "utf8"), cached);
  }
});

test("keeps pre-releases and drafts with missing dates out of the stable history validation", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const responses = [
    () => Response.json([release("v1.2.0")]),
    () => Response.json([
      release("v3.0.0-beta.1", { prerelease: true, published_at: null }),
      release("v3.1.0", { draft: true, published_at: "not-a-date" }),
      release("v2.0.0", { published_at: "2026-01-02T15:30:00.000+05:30" }),
      release("v1.2.0"),
    ]),
  ];
  let time = 100;
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, now: () => time++, fetcher: async () => responses.shift()(),
  });
  assert.equal((await checker.check()).availableVersion, "1.2.0");
  assert.deepEqual(await checker.check(), {
    currentVersion: "1.1.0", lastCheckedAt: 101, availableVersion: "2.0.0",
    releases: [
      { version: "2.0.0", publishedAt: Date.parse(publishedAt), notes: "" },
      { version: "1.2.0", publishedAt: Date.parse(publishedAt), notes: "" },
    ],
  });
});

test("an empty release list stays valid after a successful check and updates the cache", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const responses = [
    () => Response.json([release("v1.2.0")]),
    () => Response.json([]),
  ];
  let time = 100;
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, now: () => time++, fetcher: async () => responses.shift()(),
  });
  assert.equal((await checker.check()).availableVersion, "1.2.0");
  const empty = { currentVersion: "1.1.0", lastCheckedAt: 101, availableVersion: null, releases: [] };
  assert.deepEqual(await checker.check(), empty);
  assert.deepEqual(await checker.status(), empty);
  assert.deepEqual(JSON.parse(await readFile(cacheFile, "utf8")), { lastCheckedAt: 101, releases: [] });
  const restarted = createReleaseChecker({ currentVersion: "1.1.0", cacheFile });
  assert.deepEqual(await restarted.status(), empty);
});

test("keeps valid cached releases when the cache array contains null entries", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  await writeFile(cacheFile, JSON.stringify({
    lastCheckedAt: 100,
    releases: [null, { version: "1.2.0", publishedAt: 50, notes: "ok" }, { version: "1.3.0", publishedAt: null }],
  }));
  const checker = createReleaseChecker({ currentVersion: "1.1.0", cacheFile });
  assert.deepEqual(await checker.status(), {
    currentVersion: "1.1.0", lastCheckedAt: 100, availableVersion: "1.2.0",
    releases: [{ version: "1.2.0", publishedAt: 50, notes: "ok" }],
  });
});

test("a full history page rejects an invalid latest stable release and preserves the last success", async (t) => {
  for (const publishedAt of [null, "not-a-date"]) {
    const cacheFile = join(await temporaryDirectory(t), "releases.json");
    const list = Array.from({ length: 20 }, (_, number) =>
      release(`v2.0.0-rc.${number}`, { prerelease: true }));
    const requests = [];
    let first = true;
    const checker = createReleaseChecker({
      currentVersion: "1.1.0", cacheFile,
      fetcher: async (url) => {
        requests.push(new URL(url).pathname + new URL(url).search);
        if (first) return Response.json([release("v1.2.0")]);
        return url.endsWith("/latest")
          ? Response.json(release("v1.3.0", { published_at: publishedAt }))
          : Response.json(list);
      },
    });
    const baseline = await checker.check();
    first = false;
    assert.equal(baseline.availableVersion, "1.2.0");
    const cached = await readFile(cacheFile, "utf8");
    const before = await checker.status();
    assert.deepEqual(await checker.check(), { ...before, error: "invalid" });
    assert.deepEqual(await checker.status(), before);
    assert.equal(await readFile(cacheFile, "utf8"), cached);
    const path = "/repos/Hjgyhfyh/Plane/releases";
    assert.deepEqual(requests, [`${path}?per_page=20`, `${path}?per_page=20`, `${path}/latest`]);
  }
});

test("cached history keeps the newest versions when more than the limit were stored", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const records = Array.from({ length: 25 }, (_, index) => ({
    version: `v1.${index + 1}.0`, publishedAt: 1000 + index, notes: "",
  }));
  await writeFile(cacheFile, JSON.stringify({ lastCheckedAt: 2000, releases: records }));
  const checker = createReleaseChecker({
    currentVersion: "1.0.0", cacheFile, fetcher: () => { throw new Error("Synthetic offline cache check"); },
  });
  const state = await checker.status();
  assert.equal(state.lastCheckedAt, 2000);
  assert.equal(state.availableVersion, "1.25.0");
  assert.equal(state.releases.length, 20);
  assert.deepEqual(state.releases.map(({ version }) => version).slice(0, 3), ["1.25.0", "1.24.0", "1.23.0"]);
  assert.equal(state.releases.at(-1).version, "1.6.0");
});

test("damaged dates in the cache are dropped without losing valid cached versions", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  await writeFile(cacheFile, JSON.stringify({
    lastCheckedAt: 900,
    releases: [
      { version: "v2.0.0", publishedAt: "not-a-date", notes: "bad" },
      { version: "v1.2.0", publishedAt: 1234, notes: "ok" },
      { version: "v1.3.0", publishedAt: -1, notes: "bad" },
      { version: "v1.4.0-rc.1", publishedAt: 1234, notes: "pre" },
    ],
  }));
  const checker = createReleaseChecker({ currentVersion: "1.0.0", cacheFile });
  assert.deepEqual(await checker.status(), {
    currentVersion: "1.0.0", lastCheckedAt: 900, availableVersion: "1.2.0",
    releases: [{ version: "1.2.0", publishedAt: 1234, notes: "ok" }],
  });
});

test("release history, notes and cache size limits are enforced", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const body = "n".repeat(20_000);
  const list = Array.from({ length: 20 }, (_, index) => release(`v1.${index + 1}.0`, { body }));
  const checker = createReleaseChecker({
    currentVersion: "1.0.0", cacheFile,
    fetcher: async (url) => Response.json(url.endsWith("/latest") ? release("v1.21.0", { body }) : list),
  });
  const state = await checker.check();
  assert.equal(state.releases.length, 20);
  assert.equal(state.releases[0].version, "1.21.0");
  assert.equal(state.releases[0].notes.length, 12_000);
  assert.equal(state.releases.at(-1).version, "1.2.0");
  assert.equal(state.releases.at(-1).notes.length, 12_000);
  await writeFile(cacheFile, "x".repeat(2 * 1024 * 1024 + 1));
  const offline = createReleaseChecker({
    currentVersion: "1.0.0", cacheFile, fetcher: () => { throw new Error("Synthetic offline cache check"); },
  });
  assert.deepEqual(await offline.status(), {
    currentVersion: "1.0.0", lastCheckedAt: null, availableVersion: null, releases: [],
  });
});

test("distinguishes GitHub rate limits from other failures", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const responses = [
    () => new Response(null, { status: 429 }),
    () => new Response(null, { status: 403, headers: { "retry-after": "60" } }),
    () => new Response(null, { status: 403 }),
  ];
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, fetcher: () => Promise.resolve(responses.shift()()),
  });
  const baseline = { currentVersion: "1.1.0", lastCheckedAt: null, availableVersion: null, releases: [] };
  for (const error of ["limited", "limited", "unavailable"]) {
    assert.deepEqual(await checker.check(), { ...baseline, error });
  }
});

test("an interrupted GitHub reply keeps the last success and can be retried", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const responses = [
    () => Response.json([release("v1.2.0")]),
    () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("["));
        controller.error(new Error("Synthetic connection reset"));
      },
    }), { status: 200 }),
    () => Response.json([release("v1.3.0")]),
  ];
  let time = 100;
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, now: () => time++, fetcher: () => Promise.resolve(responses.shift()()),
  });
  const baseline = await checker.check();
  assert.equal(baseline.availableVersion, "1.2.0");
  const cached = await readFile(cacheFile, "utf8");
  const before = await checker.status();
  assert.deepEqual(await checker.check(), { ...before, error: "unavailable" });
  assert.deepEqual(await checker.status(), before);
  assert.equal(await readFile(cacheFile, "utf8"), cached);
  const retried = await checker.check();
  assert.equal(retried.availableVersion, "1.3.0");
  assert.equal(retried.lastCheckedAt, 101);
});

test("a stalled GitHub reply times out, resets the in-flight check and can be retried", async (t) => {
  const cacheFile = join(await temporaryDirectory(t), "releases.json");
  const controllers = [];
  const timeouts = [];
  t.mock.method(AbortSignal, "timeout", (milliseconds) => {
    timeouts.push(milliseconds);
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });
  let calls = 0;
  let started;
  const firstStarted = new Promise((resolve) => { started = resolve; });
  const checker = createReleaseChecker({
    currentVersion: "1.1.0", cacheFile, now: () => 700,
    fetcher: (url, init) => {
      calls++;
      if (calls === 1) {
        started();
        return new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("Synthetic timeout")), { once: true });
          if (init.signal.aborted) reject(new Error("Synthetic timeout"));
        });
      }
      return Promise.resolve(Response.json([release("v1.2.0")]));
    },
  });
  const checking = checker.check();
  await firstStarted;
  assert.deepEqual(timeouts, [8_000]);
  controllers[0].abort();
  assert.deepEqual(await checking, {
    currentVersion: "1.1.0", lastCheckedAt: null, availableVersion: null, releases: [], error: "timeout",
  });
  await assert.rejects(readFile(cacheFile), { code: "ENOENT" });
  const retried = await checker.check();
  assert.equal(retried.availableVersion, "1.2.0");
  assert.equal(retried.lastCheckedAt, 700);
  assert.deepEqual(timeouts, [8_000, 8_000]);
});
