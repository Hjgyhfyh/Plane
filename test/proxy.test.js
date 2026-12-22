import assert from "node:assert/strict";
import { createServer } from "node:net";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { writeStringSession } from "@mtcute/core/utils.js";
import {
  HttpProxyTcpTransport, MtProxyTcpTransport, SocksProxyTcpTransport,
} from "@mtcute/node";
import { openBackups } from "../backups.js";
import { removeLegacyProxySetting } from "../legacy-settings.js";
import { startPlane } from "../plane-server.js";
import { checkProxyConnection, telegramDestination } from "../proxy-check.js";
import { parseProxyUrl } from "../proxy-profile.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

/** @param {any} server @param {string} path @param {{ method?: string, data?: any }} [options] */
async function requestApi(server, path, { method = "GET", data } = {}) {
  const origin = "http://127.0.0.1:" + server.address().port;
  const json = data !== undefined;
  const response = await fetch(origin + "/api/" + path, {
    method,
    headers: { Origin: origin, ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(data) : undefined,
  });
  return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
}

async function eventually(check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await check();
    if (result) return result;
    await wait(10);
  }
  assert.fail("Timed out waiting for the synthetic operation");
}

/** @param {any[]} calls @param {(method: any, options: any, input: any, params: any) => any} [intercept] */
function fakeTelegram(calls, intercept = () => undefined) {
  return (options) => {
    calls.push({ event: "open", options });
    let session;
    const client = {
      async importSession(value) { session = value; },
      async exportSession() { return session ?? writeStringSession(fixtureSession()); },
      async destroy() { calls.push({ event: "close" }); },
      withParams(params) {
        params.abortSignal.throwIfAborted();
        const run = (method, standard, input) => {
          calls.push({ event: method });
          const mocked = intercept(method, options, input, params);
          return mocked === undefined ? standard : mocked;
        };
        return {
          getHistory: () => run("getHistory", []),
          getMessages: () => run("getMessages", []),
          getMe: () => run("getMe", { id: 101, firstName: "Checked", raw: {} }),
          sendCode: () => run("sendCode", { phoneCodeHash: "fixture-code-hash", type: "app" }),
          signIn: () => run("signIn", {}),
          call: ({ _ }) => run(_, _ === "account.getPassword" ? { hasPassword: false } : {}),
        };
      },
    };
    return client;
  };
}

/** @param {any} t @param {{ proxyUrl?: string, proxyMode?: string, clientFactory?: any, settingsFile?: string, settings?: Record<string, string>, proxyCheckOptions?: any }} [options] */
async function setup(t, {
  proxyUrl, proxyMode, clientFactory, settingsFile, settings, proxyCheckOptions,
} = {}) {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  if (settings) {
    settingsFile = join(directory, ".env");
    await writeFile(settingsFile, Object.entries(settings).map(([key, value]) => `${key}=${value}\n`).join(""));
  }
  const store = openBackups(directory);
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.save({
      id: "101", name: "Original 101", twoFactor: true, sessionHealth: { state: "active", checkedAt: 123 },
    }, writeStringSession(fixtureSession(1)), { twoFactor: 123 });
    if (proxyUrl !== undefined) store.saveSetting("telegram-proxy", proxyUrl);
    if (proxyMode !== undefined) store.saveSetting("telegram-proxy-mode", proxyMode);
  } finally {
    store.close();
  }
  let clock = 1_000_000;
  async function launch() {
    server = await startPlane({
      directory, assets: directory, port: 0, clientFactory, settingsFile, proxyCheckOptions,
      queueOptions: {
        now: () => clock, jitter: () => 0,
        wait: async (ms, signal) => {
          signal.throwIfAborted();
          clock += ms;
        },
      },
    });
  }
  await launch();
  const origin = () => "http://127.0.0.1:" + server.address().port;
  return {
    directory, api: (path, options) => requestApi(server, path, options),
    async restart() { await server.shutdown(); await launch(); },
    now: () => clock, advance: (ms) => { clock += ms; },
  };
}

test("makeClient passes a string proxy URL to mtcute transports for SOCKS, HTTP, HTTPS and MTProxy", async (t) => {
  const cases = [
    {
      url: "socks5://fixture:test-only-proxy-password@192.0.2.1:1080",
      type: SocksProxyTcpTransport,
      check: (transport) => {
        assert.equal(transport.proxy.version, 5);
        assert.equal(transport.proxy.host, "192.0.2.1");
        assert.equal(transport.proxy.port, 1080);
        assert.equal(transport.proxy.user, "fixture");
        assert.equal(transport.proxy.password, "test-only-proxy-password");
      },
    },
    {
      url: "socks4://fixture@192.0.2.1:1081",
      type: SocksProxyTcpTransport,
      check: (transport) => {
        assert.equal(transport.proxy.version, 4);
        assert.equal(transport.proxy.port, 1081);
      },
    },
    {
      url: "http://fixture:test-only-proxy-password@192.0.2.1:8080",
      type: HttpProxyTcpTransport,
      check: (transport) => {
        assert.equal(transport.proxy.tls, false);
        assert.equal(transport.proxy.host, "192.0.2.1");
        assert.equal(transport.proxy.port, 8080);
        assert.equal(transport.proxy.user, "fixture");
        assert.equal(transport.proxy.password, "test-only-proxy-password");
      },
    },
    {
      url: "https://fixture:test-only-proxy-password@192.0.2.1:8443",
      type: HttpProxyTcpTransport,
      check: (transport) => {
        assert.equal(transport.proxy.tls, true);
        assert.equal(transport.proxy.port, 8443);
      },
    },
    {
      url: "socks5://us%40er:p%3Ass%2Fword@192.0.2.1:1082",
      type: SocksProxyTcpTransport,
      check: (transport) => {
        assert.equal(transport.proxy.user, "us@er");
        assert.equal(transport.proxy.password, "p:ss/word");
        assert.equal(transport.proxy.host, "192.0.2.1");
      },
    },
    {
      url: "https://t.me/proxy?server=192.0.2.1&port=443&secret=3dpBFlW2hP6Hq_WOwiNeKBY",
      type: MtProxyTcpTransport,
      check: (transport) => {
        assert.equal(transport._proxy.host, "192.0.2.1");
        assert.equal(transport._proxy.port, 443);
        assert.equal(transport._proxy.secret, "3dpBFlW2hP6Hq_WOwiNeKBY");
      },
    },
  ];
  for (const scenario of cases) {
    const calls = [];
    const plane = await setup(t, { proxyUrl: scenario.url, clientFactory: fakeTelegram(calls) });
    const response = await plane.api("accounts/101/login-messages", { method: "POST" });
    assert.equal(response.status, 200, response.body?.error);
    const open = calls.find((entry) => entry.event === "open");
    assert.ok(open?.options.transport instanceof scenario.type, scenario.url);
    scenario.check(open.options.transport);
  }
});

test("makeClient rejects VLESS and never leaks the proxy string with its secret", async (t) => {
  const canary = "test-only-vless-secret-canary";
  const calls = [];
  const plane = await setup(t, {
    proxyUrl: "vless://fixture:" + canary + "@192.0.2.1:443?security=reality",
    clientFactory: fakeTelegram(calls),
  });
  const view = await plane.api("proxy");
  assert.equal(view.status, 200);
  assert.equal(view.body.valid, false);
  assert.equal(view.body.code, "PROXY_UNSUPPORTED");
  assert.equal(view.body.error, "PROXY_UNSUPPORTED");
  assert.doesNotMatch(JSON.stringify(view.body), /[А-Яа-яЁё]/);
  assert.equal(JSON.stringify(view.body).includes(canary), false);
  const response = await plane.api("accounts/101/login-messages", { method: "POST" });
  assert.equal(response.status, 400);
  assert.doesNotMatch(JSON.stringify(response.body), new RegExp(canary));
  assert.doesNotMatch(JSON.stringify(response.body), /vless:\/\//i);
  const checked = await plane.api("proxy/check", { method: "POST", data: {} });
  assert.equal(checked.status, 400);
  assert.equal(JSON.stringify(checked.body).includes(canary), false);
  const candidate = await plane.api("proxy/check", {
    method: "POST", data: { url: "vless://fixture:" + canary + "@192.0.2.1:443" },
  });
  assert.equal(candidate.status, 400);
  assert.equal(JSON.stringify(candidate.body).includes(canary), false);
  assert.equal(calls.some((entry) => entry.event === "open"), false);
});

function listenServer(t, server, host = "127.0.0.1") {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(server.address().port));
  });
}

function socks5Proxy(t, options = {}) {
  const {
    username = "us@er", password = "p:ss/word", authRequired = true,
    replyCode = 0, hang = false, targets = [], credentialsSeen = [],
  } = options;
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let stage = "greeting";
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      for (;;) {
        if (stage === "greeting") {
          if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
          const count = buffer[1];
          const methods = [...buffer.subarray(2, 2 + count)];
          buffer = buffer.subarray(2 + count);
          if (authRequired) {
            if (!methods.includes(2)) {
              socket.end(Buffer.from([5, 0xff]));
              return;
            }
            socket.write(Buffer.from([5, 2]));
            stage = "auth";
          } else {
            if (!methods.includes(0)) {
              socket.end(Buffer.from([5, 0xff]));
              return;
            }
            socket.write(Buffer.from([5, 0]));
            stage = "connect";
          }
        } else if (stage === "auth") {
          if (buffer.length < 2) return;
          const userLength = buffer[1];
          if (buffer.length < 3 + userLength) return;
          const passLength = buffer[2 + userLength];
          if (buffer.length < 3 + userLength + passLength) return;
          const user = buffer.subarray(2, 2 + userLength).toString("utf8");
          const pass = buffer.subarray(3 + userLength, 3 + userLength + passLength).toString("utf8");
          buffer = buffer.subarray(3 + userLength + passLength);
          credentialsSeen.push({ user, pass });
          const ok = user === username && pass === password;
          socket.write(Buffer.from([1, ok ? 0 : 1]));
          if (!ok) return socket.end();
          stage = "connect";
        } else {
          if (buffer.length < 4) return;
          const atyp = buffer[3];
          let address;
          let port;
          let total;
          if (atyp === 1) {
            if (buffer.length < 10) return;
            address = [...buffer.subarray(4, 8)].join(".");
            port = buffer.readUInt16BE(8);
            total = 10;
          } else if (atyp === 4) {
            if (buffer.length < 22) return;
            address = buffer.subarray(4, 20).toString("hex");
            port = buffer.readUInt16BE(20);
            total = 22;
          } else if (atyp === 3) {
            if (buffer.length < 5) return;
            const length = buffer[4];
            if (buffer.length < 7 + length) return;
            address = buffer.subarray(5, 5 + length).toString("utf8");
            port = buffer.readUInt16BE(5 + length);
            total = 7 + length;
          } else {
            return socket.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]));
          }
          buffer = buffer.subarray(total);
          targets.push({ address, port });
          if (hang) return;
          socket.write(Buffer.from([5, replyCode, 0, 1, 0, 0, 0, 0, 0, 0]));
          return;
        }
      }
    });
  });
  return listenServer(t, server, options.host ?? "127.0.0.1").then((port) => ({ port, targets, credentialsSeen }));
}

function httpProxy(t, options = {}) {
  const { username = "us@er", password = "p:ss/word", status = 200, hang = false, requests = [] } = options;
  const server = createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      if (!buffer.includes("\r\n\r\n") || hang) return;
      requests.push(buffer);
      socket.write(`HTTP/1.1 ${status} Connection Established\r\n\r\n`);
    });
  });
  return listenServer(t, server, options.host ?? "127.0.0.1").then((port) => ({
    port, requests, expectedAuth: "Basic " + Buffer.from(`${username}:${password}`, "utf8").toString("base64"),
  }));
}

test("proxy profile accepts built-in protocols, masks secrets and explains unsupported VLESS without echoing the input", () => {
  const canary = "test-only-secret-canary";
  const cases = [
    [`socks4://fixture:${canary}@192.0.2.1:1080`, "socks4"],
    ["socks5://us%40er:p%3Ass%2Fword@[2001:db8::1]:1080", "socks5"],
    ["http://fixture:" + canary + "@192.0.2.1:8080", "http"],
    ["https://fixture:" + canary + "@192.0.2.1:8443", "https"],
    ["https://t.me/proxy?server=192.0.2.1&port=443&secret=" + canary, "mtproxy"],
    ["tg://proxy?server=192.0.2.1&port=443&secret=3dpBFlW2hP6Hq_WOwiNeKBY", "mtproxy"],
  ];
  for (const [url, protocol] of cases) {
    const profile = parseProxyUrl(url);
    assert.equal(profile.protocol, protocol);
    assert.equal(profile.masked.includes(canary), false, profile.masked);
    assert.equal(profile.masked.includes("fixture"), false, profile.masked);
  }
  const socks = parseProxyUrl("socks5://us%40er:p%3Ass%2Fword@[2001:db8::1]:1080");
  assert.equal(socks.host, "[2001:db8::1]");
  assert.equal(socks.port, 1080);
  assert.equal(socks.username, "us@er");
  assert.equal(socks.password, "p:ss/word");
  assert.equal(socks.masked, "socks5://***@[2001:db8::1]:1080");
  const http = parseProxyUrl("http://fixture:" + canary + "@192.0.2.1:8080");
  assert.match(http.warning, /TLS/);
  assert.match(parseProxyUrl("http://192.0.2.1:8080").warning, /TLS/);
  assert.equal(parseProxyUrl("https://fixture:" + canary + "@192.0.2.1:8443").warning, null);
  assert.equal(parseProxyUrl("https://t.me/proxy?server=192.0.2.1&port=443&secret=" + canary).masked,
    "mtproxy://192.0.2.1:443/***");

  for (const invalid of [
    "vless://fixture:" + canary + "@192.0.2.1:443?security=reality",
    "vmess://fixture:" + canary + "@192.0.2.1:443",
    "socks5h://fixture:" + canary + "@192.0.2.1:1080",
    "socks5://fixture:" + canary + "@192.0.2.1:99999",
    "http://fixture:" + canary + "@",
    "socks5://fixture:" + canary + "@192.0.2.1:1080/path",
    "https://t.me/proxy?server=192.0.2.1&port=443",
    "",
  ]) {
    assert.throws(() => parseProxyUrl(invalid), (error) => {
      const failure = /** @type {Error} */ (error);
      assert.equal(String(failure.message).includes(canary), false);
      assert.equal(String(failure.message).includes("vless://"), false);
      return true;
    });
  }
  assert.throws(() => parseProxyUrl("vless://" + canary + "@192.0.2.1:443"), /VLESS/);
});

test("proxy check negotiates SOCKS5 and HTTP CONNECT with Telegram destination without account auth", async (t) => {
  const socks = await socks5Proxy(t);
  const socksProfile = parseProxyUrl(`socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${socks.port}`);
  const socksResult = await checkProxyConnection(socksProfile, { timeoutMs: 2_000 });
  assert.equal(socksResult.ok, true);
  assert.equal(socksResult.status, "ok");
  assert.equal(socksResult.portReachable, true);
  assert.equal(socksResult.protocolNegotiated, true);
  assert.equal(socksResult.telegramReachable, true);
  assert.deepEqual(socks.credentialsSeen, [{ user: "us@er", pass: "p:ss/word" }]);
  assert.deepEqual(socks.targets, [{ address: telegramDestination.address, port: telegramDestination.port }]);

  const http = await httpProxy(t);
  const httpProfile = parseProxyUrl(`http://us%40er:p%3Ass%2Fword@127.0.0.1:${http.port}`);
  const httpResult = await checkProxyConnection(httpProfile, { timeoutMs: 2_000 });
  assert.equal(httpResult.ok, true);
  assert.equal(httpResult.telegramReachable, true);
  assert.match(http.requests[0], /^CONNECT 149\.154\.167\.51:443 HTTP\/1\.1\r\n/);
  assert.ok(http.requests[0].includes(`Proxy-Authorization: ${http.expectedAuth}\r\n`));

  const rejected = await socks5Proxy(t, { replyCode: 2 });
  const rejectedResult = await checkProxyConnection(
    parseProxyUrl(`socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${rejected.port}`), { timeoutMs: 2_000 });
  assert.equal(rejectedResult.ok, false);
  assert.equal(rejectedResult.portReachable, true);
  assert.equal(rejectedResult.protocolNegotiated, true);
  assert.equal(rejectedResult.telegramReachable, false);
  assert.equal(rejectedResult.code, "PROXY_ROUTE_REFUSED");
});

test("proxy check handles wrong password, closed port, timeout, IPv6 and MTProxy port-only results without leaking secrets", async (t) => {
  const canary = "test-only-proxy-password-canary";
  const socks = await socks5Proxy(t);
  const wrongPassword = await checkProxyConnection(
    parseProxyUrl(`socks5://us%40er:${canary}@127.0.0.1:${socks.port}`), { timeoutMs: 2_000 });
  assert.equal(wrongPassword.ok, false);
  assert.equal(wrongPassword.portReachable, true);
  assert.equal(wrongPassword.telegramReachable, false);
  assert.equal(wrongPassword.code, "PROXY_AUTH_FAILED");
  assert.equal(JSON.stringify(wrongPassword).includes(canary), false);

  const http = await httpProxy(t, { status: 407 });
  const rejectedHttp = await checkProxyConnection(
    parseProxyUrl(`http://us%40er:${canary}@127.0.0.1:${http.port}`), { timeoutMs: 2_000 });
  assert.equal(rejectedHttp.code, "PROXY_AUTH_FAILED");
  assert.equal(rejectedHttp.portReachable, true);
  assert.equal(JSON.stringify(rejectedHttp).includes(canary), false);

  const closed = await socks5Proxy(t);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const closedPort = closed.port;
  // Close the listener explicitly by binding the port only for discovery.
  const unavailable = await new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = /** @type {import("node:net").AddressInfo} */ (probe.address()).port;
      probe.close(() => resolve(port));
    });
  });
  const closedResult = await checkProxyConnection(
    parseProxyUrl(`socks5://127.0.0.1:${unavailable}`), { timeoutMs: 2_000 });
  assert.equal(closedResult.portReachable, false);
  assert.equal(closedResult.code, "PROXY_PORT_UNREACHABLE");
  assert.ok(closedPort > 0);

  const hanging = await socks5Proxy(t, { hang: true });
  const started = Date.now();
  const timeout = await checkProxyConnection(
    parseProxyUrl(`socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${hanging.port}`), { timeoutMs: 120 });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.portReachable, true);
  assert.equal(timeout.telegramReachable, false);
  assert.equal(timeout.code, "PROXY_TIMEOUT");
  assert.ok(Date.now() - started < 2_000);

  const mtproxy = await new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.on("error", () => {}));
    const port = listenServer(t, server).then((value) => resolve(value), reject);
    return port;
  });
  const mtproxyResult = await checkProxyConnection(
    parseProxyUrl(`https://t.me/proxy?server=127.0.0.1&port=${mtproxy}&secret=3dpBFlW2hP6Hq_WOwiNeKBY`), { timeoutMs: 2_000 });
  assert.equal(mtproxyResult.ok, true);
  assert.equal(mtproxyResult.status, "port-only");
  assert.equal(mtproxyResult.portReachable, true);
  assert.equal(mtproxyResult.telegramReachable, null);

  try {
    const ipv6 = await socks5Proxy(t, { host: "::1" });
    const ipv6Result = await checkProxyConnection(
      parseProxyUrl(`socks5://us%40er:p%3Ass%2Fword@[::1]:${ipv6.port}`), { timeoutMs: 2_000 });
    assert.equal(ipv6Result.ok, true);
    assert.deepEqual(ipv6.targets, [{ address: telegramDestination.address, port: telegramDestination.port }]);
  } catch (error) {
    if (error?.code !== "EADDRNOTAVAIL" && error?.code !== "EAFNOSUPPORT") throw error;
    t.diagnostic("IPv6 loopback is unavailable in this environment");
  }
});

test("proxy settings API saves, masks, warns, checks only on request and deletes without fallback to legacy env", async (t) => {
  const calls = [];
  const proxy = await socks5Proxy(t);
  const canary = "test-only-api-proxy-password";
  const plane = await setup(t, { clientFactory: fakeTelegram(calls), proxyCheckOptions: { timeoutMs: 2_000 } });
  const initial = await plane.api("proxy");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.mode, "direct");
  assert.equal(initial.body.masked, null);
  assert.deepEqual(initial.body.updates, { mode: "manual", usesTelegramProxy: false });

  const invalid = await plane.api("proxy", {
    method: "POST", data: { url: `vless://fixture:${canary}@192.0.2.1:443` },
  });
  assert.equal(invalid.status, 400);
  assert.equal(JSON.stringify(invalid.body).includes(canary), false);
  assert.equal(JSON.stringify(invalid.body).includes("vless://"), false);

  const saved = await plane.api("proxy", {
    method: "POST", data: { url: `socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${proxy.port}` },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.mode, "proxy");
  assert.equal(saved.body.protocol, "socks5");
  assert.equal(saved.body.masked, `socks5://***@127.0.0.1:${proxy.port}`);
  assert.equal(JSON.stringify(saved.body).includes("p%3Ass"), false);

  const listed = await plane.api("proxy");
  assert.equal(listed.body.masked, saved.body.masked);
  assert.equal(calls.length, 0, "settings endpoints must not open Telegram clients");
  await plane.restart();
  assert.equal((await plane.api("proxy")).body.masked, saved.body.masked);

  const checked = await plane.api("proxy/check", { method: "POST", data: {} });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.ok, true);
  assert.equal(checked.body.telegramReachable, true);
  assert.deepEqual(proxy.targets, [{ address: telegramDestination.address, port: telegramDestination.port }]);

  const badCheck = await plane.api("proxy/check", {
    method: "POST", data: { url: `socks5://us%40er:${canary}@127.0.0.1:${proxy.port}` },
  });
  assert.equal(badCheck.status, 200);
  assert.equal(badCheck.body.ok, false);
  assert.equal(badCheck.body.portReachable, true);
  assert.equal(badCheck.body.telegramReachable, false);
  assert.equal(badCheck.body.code, "PROXY_AUTH_FAILED");
  assert.equal(JSON.stringify(badCheck.body).includes(canary), false);

  const badSecret = await plane.api("proxy", {
    method: "POST", data: { url: `https://t.me/proxy?server=192.0.2.1&port=443&secret=${canary}` },
  });
  assert.equal(badSecret.status, 400);
  assert.equal(JSON.stringify(badSecret.body).includes(canary), false);

  const http = await plane.api("proxy", {
    method: "POST", data: { url: `http://us%40er:${canary}@127.0.0.1:${proxy.port}` },
  });
  assert.equal(http.status, 200);
  assert.match(http.body.warning, /TLS/);
  assert.equal(http.body.masked, `http://***@127.0.0.1:${proxy.port}`);

  const removed = await plane.api("proxy", { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.mode, "direct");
  assert.equal(removed.body.masked, null);
  await plane.restart();
  assert.equal((await plane.api("proxy")).body.mode, "direct");
});

test("changing proxy cancels active work, closes clients and preserves FLOOD_WAIT pauses", async (t) => {
  const calls = [];
  let sdkSignal;
  let release;
  const first = await socks5Proxy(t);
  const second = await socks5Proxy(t);
  const plane = await setup(t, {
    proxyUrl: `socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${first.port}`,
    clientFactory: fakeTelegram(calls, (method, _options, _input, params) => {
      if (method === "getMe") {
        sdkSignal = params.abortSignal;
        return new Promise((resolve) => {
          release = resolve;
          params.abortSignal.addEventListener("abort", () => {
            release?.(Promise.reject(params.abortSignal.reason));
          }, { once: true });
        });
      }
    }),
  });
  const job = await plane.api("accounts/refresh", {
    method: "POST", data: { ids: ["101"], fields: ["profile"] },
  });
  assert.equal(job.status, 202);
  await eventually(() => sdkSignal);
  const switched = await plane.api("proxy", {
    method: "POST", data: { url: `socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${second.port}` },
  });
  assert.equal(switched.status, 200);
  assert.equal(sdkSignal.aborted, true);
  await eventually(async () => {
    const result = await plane.api("accounts/refresh/" + job.body.id);
    return result.body.done && result.body;
  });
  await eventually(() => calls.some((entry) => entry.event === "close"));
  const opened = calls.filter((entry) => entry.event === "open");
  assert.equal(opened.length, 1);
  assert.ok(opened[0].options.transport instanceof SocksProxyTcpTransport);
  assert.equal(opened[0].options.transport.proxy.port, first.port);
  const done = (await plane.api("accounts/refresh/" + job.body.id)).body;
  assert.equal(done.results[0].code, "CANCELLED");

  calls.length = 0;
  const paused = await setup(t, {
    proxyUrl: `socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${first.port}`,
    clientFactory: fakeTelegram(calls, (method) => {
      if (method === "getMe") {
        throw Object.assign(new Error("synthetic flood"), { code: 420, text: "FLOOD_WAIT_300" });
      }
    }),
  });
  const floodJob = await paused.api("accounts/refresh", { method: "POST", data: { ids: ["101"], fields: ["profile"] } });
  await eventually(async () => {
    const result = await paused.api("accounts/refresh/" + floodJob.body.id);
    return result.body.done && result.body;
  });
  const before = (await paused.api("config")).body.pause;
  assert.equal(before.code, "FLOOD_WAIT");
  const switchedPaused = await paused.api("proxy", { method: "POST", data: { url: "http://127.0.0.1:9" } });
  assert.equal(switchedPaused.status, 200);
  const after = (await paused.api("config")).body.pause;
  assert.deepEqual(after, before);
});

test("proxy refusal returns a clear error, stops the batch and never opens a direct client", async (t) => {
  const canary = "test-only-refused-proxy-password";
  const calls = [];
  const plane = await setup(t, {
    proxyUrl: `socks5://fixture:${canary}@192.0.2.1:1080`,
    clientFactory: fakeTelegram(calls, (method) => {
      if (method === "getMe" || method === "getHistory") {
        throw Object.assign(new Error("connect ECONNREFUSED 192.0.2.1:1080"), { code: "ECONNREFUSED" });
      }
    }),
  });
  const direct = await plane.api("accounts/101/login-messages", { method: "POST" });
  assert.equal(direct.status, 502);
  assert.equal(direct.body.code, "PROXY_UNAVAILABLE");
  assert.equal(direct.body.error, "PROXY_UNAVAILABLE");
  assert.equal(JSON.stringify(direct.body).includes(canary), false);
  const opened = calls.filter((entry) => entry.event === "open");
  assert.ok(opened.length >= 1);
  assert.ok(opened.every((entry) => entry.options.transport instanceof SocksProxyTcpTransport));

  calls.length = 0;
  const refresh = await plane.api("accounts/refresh", { method: "POST", data: { fields: ["profile"] } });
  assert.equal(refresh.status, 202);
  const done = await eventually(async () => {
    const result = await plane.api("accounts/refresh/" + refresh.body.id);
    return result.body.done && result.body;
  });
  assert.equal(done.results[0].state, "failed");
  assert.equal(done.results[0].code, "PROXY_UNAVAILABLE");
  assert.equal(done.results[0].scope, "global");
  assert.equal(calls.filter((entry) => entry.event === "open").length, 1);
  assert.equal(calls.filter((entry) => entry.event === "open")
    .every((entry) => entry.options.transport instanceof SocksProxyTcpTransport), true);
});

test("deleting a migrated proxy selects explicit direct mode and does not restore the legacy env proxy", async (t) => {
  const calls = [];
  const canary = "test-only-legacy-env-proxy-secret";
  const plane = await setup(t, {
    settings: { PLANE_TELEGRAM_PROXY: `socks5://fixture:${canary}@192.0.2.1:1080` },
    clientFactory: fakeTelegram(calls),
  });
  const initial = await plane.api("proxy");
  assert.equal(initial.body.mode, "proxy");
  assert.equal(initial.body.masked, "socks5://***@192.0.2.1:1080");
  assert.equal(JSON.stringify(initial.body).includes(canary), false);
  assert.equal((await plane.api("accounts/101/login-messages", { method: "POST" })).status, 200);
  const proxied = calls.find((entry) => entry.event === "open");
  assert.ok(proxied.options.transport instanceof SocksProxyTcpTransport);

  calls.length = 0;
  const removed = await plane.api("proxy", { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.mode, "direct");
  assert.equal((await plane.api("accounts/101/login-messages", { method: "POST" })).status, 200);
  const direct = calls.find((entry) => entry.event === "open");
  assert.equal("transport" in direct.options, false);

  calls.length = 0;
  await plane.restart();
  assert.equal((await plane.api("proxy")).body.mode, "direct");
  assert.equal((await plane.api("accounts/101/login-messages", { method: "POST" })).status, 200);
  assert.equal("transport" in calls.find((entry) => entry.event === "open").options, false);
});

test("removing PLANE_TELEGRAM_PROXY from the legacy .env keeps other lines and runs only when present", async (t) => {
  const directory = await temporaryDirectory(t);
  const file = join(directory, ".env");
  const canary = "test-only-legacy-file-secret";
  const original = "PLANE_PORT=5174\r\n# comment\r\nTELEGRAM_API_HASH=0123456789abcdef0123456789abcdef\r\n"
    + `PLANE_TELEGRAM_PROXY=socks5://fixture:${canary}@192.0.2.1:1080\r\nTAIL=1\r\n`;
  await writeFile(file, original);
  assert.equal(removeLegacyProxySetting(file), true);
  const updated = await readFile(file, "utf8");
  assert.equal(updated.includes("PLANE_TELEGRAM_PROXY"), false);
  assert.equal(updated.includes(canary), false);
  assert.equal(updated, "PLANE_PORT=5174\r\n# comment\r\nTELEGRAM_API_HASH=0123456789abcdef0123456789abcdef\r\nTAIL=1\r\n");
  assert.equal(removeLegacyProxySetting(file), false);
  assert.equal(removeLegacyProxySetting(join(directory, "missing.env")), false);
});

test("proxy check reports HTTPS proxy TLS failure and direct mode without any Telegram authorization", async (t) => {
  const plain = await socks5Proxy(t);
  const secure = await checkProxyConnection(
    parseProxyUrl(`https://us%40er:p%3Ass%2Fword@127.0.0.1:${plain.port}`), { timeoutMs: 500 });
  assert.equal(secure.ok, false);
  assert.equal(secure.portReachable, true);
  assert.equal(secure.telegramReachable, false);
  assert.equal(secure.code, "PROXY_PROTOCOL_ERROR");

  const listener = createServer((socket) => socket.end());
  const port = await listenServer(t, listener);
  const direct = await checkProxyConnection(null, { target: { address: "127.0.0.1", port }, timeoutMs: 1_000 });
  assert.equal(direct.ok, true);
  assert.equal(direct.protocol, "direct");
  assert.equal(direct.telegramReachable, true);

  const closedPort = await new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const value = /** @type {import("node:net").AddressInfo} */ (probe.address()).port;
      probe.close(() => resolve(value));
    });
  });
  const missing = await checkProxyConnection(null, { target: { address: "127.0.0.1", port: closedPort }, timeoutMs: 1_000 });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "TELEGRAM_UNREACHABLE");
});

test("changing proxy closes an open phone sign-in flow", async (t) => {
  const calls = [];
  const proxy = await socks5Proxy(t);
  const plane = await setup(t, {
    proxyUrl: `socks5://us%40er:p%3Ass%2Fword@127.0.0.1:${proxy.port}`,
    clientFactory: fakeTelegram(calls),
  });
  const started = await plane.api("phone/start", { method: "POST", data: { phone: "+12025550123" } });
  assert.equal(started.status, 200);
  assert.equal(started.body.stage, "code");
  assert.equal(calls.filter((entry) => entry.event === "open").length, 1);
  const removed = await plane.api("proxy", { method: "DELETE" });
  assert.equal(removed.status, 200);
  await eventually(() => calls.some((entry) => entry.event === "close"));
  const verified = await plane.api("phone/verify", { method: "POST", data: { id: started.body.id, value: "00000" } });
  assert.equal(verified.status, 410);
});
