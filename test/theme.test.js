import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { startPlane } from "../plane-server.js";
import { appearanceFor, themeOptions } from "../theme-text.js";
import { DEFAULT_THEME, THEMES, validTheme } from "../theme-values.js";
import {
  readTheme, themeSettingsFile, windowBackgroundColor, writeTheme,
} from "../theme-settings.js";
import { temporaryDirectory } from "./fixtures.js";

/**
 * @param {number} port
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [options]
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

test("stores only a whitelisted theme identifier and falls back to monochrome on damage", async (t) => {
  const directory = await temporaryDirectory(t);
  assert.equal(DEFAULT_THEME, "mono");
  assert.deepEqual(THEMES, ["mono", "violet"]);
  assert.equal(validTheme("mono"), true);
  assert.equal(validTheme("violet"), true);
  for (const value of ["neon", "", null, undefined, 1, {}, []]) assert.equal(validTheme(value), false);
  assert.equal(readTheme(directory), "mono");
  assert.equal(windowBackgroundColor("mono"), "#121212");
  assert.equal(windowBackgroundColor("violet"), "#11121e");
  assert.equal(windowBackgroundColor("neon"), "#121212");

  writeTheme(directory, "violet");
  assert.equal(readTheme(directory), "violet");
  assert.deepEqual(JSON.parse(await readFile(themeSettingsFile(directory), "utf8")), { theme: "violet" });
  assert.deepEqual(await readdir(directory), ["app-settings.json"]);
  writeTheme(directory, "mono");
  assert.equal(readTheme(directory), "mono");
  assert.throws(() => writeTheme(directory, "neon"), /Unsupported/);

  for (const damaged of ["", "{", "null", '{"theme":"neon"}', '{"theme":123}', '{"theme":"violet"' , "[]", '"violet"']) {
    await writeFile(themeSettingsFile(directory), damaged);
    assert.equal(readTheme(directory), "mono", damaged);
  }
});

test("reports a failed write without leaving temporary files behind", async (t) => {
  const directory = await temporaryDirectory(t);
  await mkdir(themeSettingsFile(directory));
  assert.throws(() => writeTheme(directory, "violet"));
  assert.deepEqual(await readdir(directory), ["app-settings.json"]);
  assert.equal(readTheme(directory), "mono");
});

test("local theme preferences API validates, persists and reports write failures", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  server = await startPlane({
    directory, assets: directory, port: 0,
    clientFactory: () => assert.fail("Theme preferences must not open a Telegram client"),
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const post = (body, headers = {}) => http(port, "/api/preferences/theme", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body,
  });
  assert.deepEqual(JSON.parse((await http(port, "/api/preferences/theme")).text), { theme: "mono" });
  assert.equal((await post(JSON.stringify({ theme: "violet" }), { Origin: "http://example.test" })).status, 403);
  assert.equal((await post(JSON.stringify({ theme: "neon" }))).status, 400);
  assert.equal((await post(JSON.stringify({ theme: ["violet"] }))).status, 400);
  assert.equal((await post('{"theme":')).status, 400);
  assert.equal((await post(JSON.stringify({ theme: "violet", extra: "x".repeat(2000) }))).status, 413);
  assert.deepEqual(JSON.parse((await http(port, "/api/preferences/theme")).text), { theme: "mono" });
  assert.equal((await post(JSON.stringify({ theme: "violet" }))).status, 204);
  assert.deepEqual(JSON.parse((await http(port, "/api/preferences/theme")).text), { theme: "violet" });
  assert.deepEqual(JSON.parse(await readFile(themeSettingsFile(directory), "utf8")), { theme: "violet" });
  assert.equal((await post(JSON.stringify({ theme: "mono" }))).status, 204);
  assert.deepEqual(JSON.parse((await http(port, "/api/preferences/theme")).text), { theme: "mono" });

  await rm(themeSettingsFile(directory));
  await mkdir(themeSettingsFile(directory));
  const failed = await post(JSON.stringify({ theme: "violet" }));
  assert.equal(failed.status, 500);
  assert.ok(JSON.parse(failed.text).error);
  assert.deepEqual(JSON.parse((await http(port, "/api/preferences/theme")).text), { theme: "mono" });
});

test("appearance labels are localized for four languages", () => {
  for (const locale of ["ru", "en", "es", "zh-CN"]) {
    const text = appearanceFor(locale);
    assert.ok(text.title.length > 0);
    assert.ok(text.group.length > 0);
    assert.ok(text.saveError.length > 0);
    for (const option of themeOptions) assert.ok(text[option.id].length > 0);
  }
  assert.equal(appearanceFor("ru").mono, "Чёрно-белая");
  assert.equal(appearanceFor("ru").violet, "Фиолетовая");
  assert.equal(appearanceFor("ru").title, "Оформление");
  assert.equal(appearanceFor("en").title, "Appearance");
  assert.equal(appearanceFor("es").title, "Apariencia");
  assert.equal(appearanceFor("zh-CN").title, "外观");
  assert.equal(appearanceFor("fr").title, "Оформление");
  assert.deepEqual(themeOptions.map(({ id }) => id), ["mono", "violet"]);
});

test("theme contract applies before the first frame and keeps hardcoded colors out of screens", async () => {
  const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const [themeCss, lockedCss, styleCss, desktopCss, index, lockedHtml, themeInit, lockedTheme, preload, main, build, accounts, appearance] =
    await Promise.all([
      read("theme.css"), read("desktop/locked.css"), read("style.css"), read("desktop.css"),
      read("index.html"), read("desktop/locked.html"), read("public/theme-init.js"), read("desktop/locked-theme.js"),
      read("desktop/preload.cjs"), read("desktop/main.mjs"), read("desktop/stage-files.mjs"),
      read("Accounts.jsx"), read("AppearanceSettings.jsx"),
    ]);
  const themeBlock = (css, selector) => {
    const start = css.indexOf(selector);
    assert.notEqual(start, -1, selector);
    const open = css.indexOf("{", start);
    const close = css.indexOf("\n}", open);
    return css.slice(open, close);
  };
  const mono = themeBlock(themeCss, ':root[data-theme="mono"]');
  const violet = themeBlock(themeCss, ':root[data-theme="violet"]');
  const tokens = [
    "--bg-canvas", "--bg-window", "--window-background", "--bg-surface", "--bg-surface-strong", "--bg-input",
    "--glass-regular", "--glass-clear", "--glass-control", "--glass-edge", "--glass-edge-hover",
    "--text-primary", "--text-secondary", "--text-muted", "--accent", "--accent-strong", "--accent-contrast",
    "--focus-ring", "--primary-background", "--primary-background-hover", "--premium", "--stars",
    "--danger", "--danger-bg", "--danger-border", "--warning", "--warning-bg", "--warning-border",
    "--success", "--scrollbar-thumb",
  ];
  for (const token of tokens) {
    assert.ok(mono.includes(`${token}:`), `mono ${token}`);
    assert.ok(violet.includes(`${token}:`), `violet ${token}`);
  }
  for (const token of ["--bg-canvas", "--bg-surface", "--text-primary", "--text-secondary", "--text-muted", "--glass-edge"]) {
    const value = mono.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    assert.ok(value, `mono ${token} hex`);
    assert.equal(value.slice(1, 3).toLowerCase(), value.slice(3, 5).toLowerCase(), `${token} red=green`);
    assert.equal(value.slice(3, 5).toLowerCase(), value.slice(5, 7).toLowerCase(), `${token} green=blue`);
  }
  assert.match(lockedCss, /:root,\s*\n:root\[data-theme="mono"\]/);
  assert.match(lockedCss, /:root\[data-theme="violet"\]/);
  assert.doesNotMatch(styleCss, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(desktopCss, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(accounts, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(styleCss, /img\s*\{[^}]*filter\s*:/);
  assert.match(index, /<script src="\/theme-init\.js"><\/script>/);
  assert.doesNotMatch(index, /<script[^>]*type="module"[^>]*src="\/theme-init\.js"/);
  assert.ok(index.indexOf('<script src="/theme-init.js"></script>') < index.indexOf('<div id="root">'));
  assert.ok(index.indexOf('<script src="/theme-init.js"></script>') < index.indexOf('<script type="module" src="/main.jsx">'));
  assert.match(themeInit, /window\.planeDesktop\.getTheme\(\)/);
  assert.match(themeInit, /request\.open\("GET", "\/api\/preferences\/theme", false\)/);
  assert.match(styleCss, /\.appearance-glass \.glass \{[^}]*transition: none !important;/);
  assert.match(styleCss, /\.appearance-glass \.glass > div \{[^}]*font-family: inherit !important;[^}]*text-shadow: none !important;/);
  assert.ok(lockedHtml.indexOf("locked-theme.js") < lockedHtml.indexOf("locked.css"));
  assert.match(lockedHtml, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.match(lockedTheme, /planeDesktop\.getTheme/);
  assert.match(preload, /getTheme:\s*\(\)\s*=>\s*ipcRenderer\.sendSync\("plane:theme-get"\)/);
  assert.match(preload, /setTheme:\s*\(theme\)\s*=>\s*ipcRenderer\.invoke\("plane:theme-set", theme\)/);
  assert.match(main, /let currentTheme = readTheme\(data\)/);
  assert.match(main, /backgroundColor: windowBackgroundColor\(currentTheme\)/);
  for (const file of ["theme-settings.js", "theme-values.js", "desktop/locked-theme.js"]) {
    assert.ok(build.includes(`"${file}"`), `desktop stage files include ${file}`);
  }
  assert.match(accounts, /<AppearanceSettings locale=\{locale\} onBusy=\{setBusy\} \/>/);
  assert.match(accounts, /className="api-settings-button"/);
  assert.match(accounts, /const settingsLabel = configured \? t\("api\.settingsTitle"\) : t\("accounts\.settings"\);/);
  assert.match(accounts, /aria-label=\{settingsLabel\}/);
  assert.match(accounts, /id="account-dialog-title">\{settingsLabel\}/);
  assert.doesNotMatch(accounts, /\{configured && \(\s*<button type="button" className="api-settings-button"/);
  assert.match(appearance, /from "liquid-glass-react"/);
  assert.match(appearance, /role="radiogroup"/);
  assert.match(appearance, /<Check aria-hidden="true" \/>/);
});

test("blocking theme bootstrap applies the whitelisted theme synchronously", async () => {
  const source = await readFile(new URL("../public/theme-init.js", import.meta.url), "utf8");
  function bootstrap(overrides = {}) {
    const dataset = {};
    const sandbox = {
      document: { documentElement: { dataset } },
      window: {},
      ...overrides,
    };
    runInNewContext(source, sandbox);
    return dataset.theme;
  }
  const browserResponse = (theme) => function FakeRequest() {
    this.status = 200;
    this.responseText = JSON.stringify(theme === undefined ? {} : { theme });
    this.open = (method, url, isAsync) => {
      assert.equal(method, "GET");
      assert.equal(url, "/api/preferences/theme");
      assert.equal(isAsync, false);
    };
    this.send = () => {};
  };
  assert.equal(bootstrap(), "mono");
  assert.equal(bootstrap({ window: { planeDesktop: { getTheme: () => "violet" } } }), "violet");
  assert.equal(bootstrap({ window: { planeDesktop: { getTheme: () => "mono" } } }), "mono");
  assert.equal(bootstrap({ window: { planeDesktop: { getTheme: () => "neon" } } }), "mono");
  assert.equal(bootstrap({ window: { planeDesktop: { getTheme: () => { throw new Error("synthetic"); } } } }), "mono");
  assert.equal(bootstrap({ XMLHttpRequest: browserResponse("violet") }), "violet");
  assert.equal(bootstrap({ XMLHttpRequest: browserResponse("neon") }), "mono");
  assert.equal(bootstrap({ XMLHttpRequest: browserResponse(undefined) }), "mono");
  assert.equal(bootstrap({ XMLHttpRequest: function BrokenRequest() {
    this.open = () => {};
    this.send = () => { throw new Error("offline"); };
  } }), "mono");
});
