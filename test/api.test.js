import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, temporaryDirectory } from "./fixtures.js";

/**
 * @param {number} port
 * @param {string} path
 * @param {{method?: string, headers?: Record<string, string|number|undefined>, body?: string|Buffer}} [options]
 */
function http(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = body === undefined ? headers : { ...headers, "Content-Length": Buffer.byteLength(body) };
    const req = request({
      hostname: "127.0.0.1", port, path, method, headers: requestHeaders, agent: false,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.setTimeout(3000, () => req.destroy(new Error(`Timed out: ${method} ${path}`)));
    req.once("error", reject);
    req.end(body);
  });
}

test("local API enforces desktop token, Host, Origin and input limits", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const desktopToken = "synthetic-desktop-token";
  server = await startPlane({
    directory, assets: directory, port: 0, desktopToken,
    clientFactory: () => assert.fail("This test must never open a Telegram client"),
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const headers = { "X-Plane-Desktop": desktopToken };
  assert.equal((await http(port, "/api/accounts")).status, 403);
  assert.equal((await http(port, "/api/accounts", { headers: { ...headers, "X-Plane-Desktop": "wrong" } })).status, 403);
  assert.equal((await http(port, "/api/accounts", { headers: { ...headers, Host: "example.test" } })).status, 403);
  assert.equal((await http(port, "/api/accounts", { headers: { ...headers, Host: `127.0.0.1:${port + 1}` } })).status, 403);
  assert.equal((await http(port, "/api/accounts", { headers: { ...headers, Origin: "http://example.test" } })).status, 403);
  assert.equal((await http(port, "/api/accounts", { headers: { ...headers, Host: `localhost:${port}` } })).status, 200);
  const empty = await http(port, "/api/accounts", { headers });
  assert.deepEqual(JSON.parse(empty.text), []);
  assert.equal(empty.headers["cache-control"], "no-store");
  assert.match(empty.headers["content-security-policy"], /default-src 'self'/);

  const config = (body, extra = {}) => http(port, "/api/config", {
    method: "POST",
    headers: { ...headers, Origin: origin, "Content-Type": "application/json", ...extra },
    body: JSON.stringify(body),
  });
  assert.equal((await config(fixtureCredentials, { Origin: "http://example.test" })).status, 403);
  assert.equal((await http(port, "/api/config", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(fixtureCredentials),
  })).status, 403);
  assert.equal((await config({ apiId: "-1", apiHash: "bad" })).status, 400);
  assert.equal((await config({ ...fixtureCredentials, extra: "x".repeat(5000) })).status, 400);
  assert.equal((await http(port, "/api/config", {
    method: "POST", headers: { ...headers, Origin: origin, "Content-Type": "application/json" }, body: "{",
  })).status, 400);
  assert.equal((await config(fixtureCredentials)).status, 200);
  assert.equal(JSON.parse((await http(port, "/api/config", { headers })).text).locale, "ru");
  const setLanguage = (locale, writeOrigin = origin) => http(port, "/api/preferences/language", {
    method: "POST", headers: { ...headers, Origin: writeOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ locale }),
  });
  assert.equal((await setLanguage("zh-CN", "http://example.test")).status, 403);
  const invalidLanguage = await setLanguage("fr");
  assert.equal(invalidLanguage.status, 400);
  const invalidLanguageBody = JSON.parse(invalidLanguage.text);
  assert.equal(invalidLanguageBody.code, "LANGUAGE_UNSUPPORTED");
  assert.equal(invalidLanguageBody.error, "LANGUAGE_UNSUPPORTED");
  assert.deepEqual(invalidLanguageBody.params, {});
  assert.equal((await setLanguage("zh-CN")).status, 204);
  assert.equal(JSON.parse((await http(port, "/api/config", { headers })).text).locale, "zh-CN");
  const jsonHeaders = { ...headers, Origin: origin, "Content-Type": "application/json" };
  const invalidDate = await http(port, "/api/accounts/101/premium-end", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ date: "2026-02-30" }),
  });
  assert.equal(invalidDate.status, 400);
  const invalidDateBody = JSON.parse(invalidDate.text);
  assert.equal(invalidDateBody.code, "PREMIUM_DATE_REQUIRED");
  assert.deepEqual(invalidDateBody.params, {});
  assert.doesNotMatch(invalidDateBody.error, /[А-Яа-яЁё]/);
  assert.equal((await http(port, "/api/accounts/not-a-number/premium-end", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ date: "2027-01-31" }),
  })).status, 404);
  assert.equal((await http(port, "/api/accounts/101/premium-end", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ date: "2027-01-31" }),
  })).status, 404);
  assert.equal((await http(port, "/api/accounts/101/premium", { headers })).status, 404);
  const writeHeaders = { ...headers, Origin: origin };
  assert.equal((await http(port, "/api/accounts/101/backup/session", { method: "POST", headers: writeHeaders })).status, 404);
  assert.equal((await http(port, "/api/accounts/not-a-number/backup/session", { method: "POST", headers: writeHeaders })).status, 404);
  assert.equal((await http(port, "/api/accounts/101/backup/unknown", { method: "POST", headers: writeHeaders })).status, 404);
  assert.equal((await http(port, "/api/phone/start", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ phone: "not-a-phone" }),
  })).status, 400);
  assert.equal((await http(port, "/api/accounts/refresh", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ ids: ["101"], padding: "x".repeat(40 * 1024) }),
  })).status, 400);
  const form = new FormData();
  assert.equal((await fetch(origin + "/api/import/session", {
    method: "POST", headers: { Origin: origin, "X-Plane-Desktop": desktopToken }, body: form,
  })).status, 400);

  const exportUrl = origin + "/api/accounts/101/backup/session";
  await server.shutdown();
  server = undefined;
  await assert.rejects(() => fetch(exportUrl, { method: "POST", headers: writeHeaders, signal: AbortSignal.timeout(1_000) }));
  await assert.rejects(() => fetch(origin + "/api/accounts", { headers, signal: AbortSignal.timeout(1_000) }));
});
