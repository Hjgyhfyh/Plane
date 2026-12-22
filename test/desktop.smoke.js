import assert from "node:assert/strict";
import { access, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { _electron as electron } from "playwright";
import { openBackups } from "../backups.js";
import { databaseKind, vaultPaths } from "../vault-paths.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";
import { writeStringSession } from "@mtcute/core/utils.js";

const masterPassword = "Synthetic Windows test password";

async function unlock(page, setup) {
  await page.waitForURL(/\/locked\.html$/);
  await page.getByLabel("Мастер-пароль", { exact: true }).fill(masterPassword);
  if (setup) await page.getByLabel("Повторите мастер-пароль").fill(masterPassword);
  await page.getByRole("button", { name: setup ? "Создать хранилище" : "Разблокировать" }).click();
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/, { timeout: 15_000 }).catch(async (error) => {
    const text = await page.locator("#error").textContent().catch(() => "");
    throw new Error(text ? "Desktop unlock failed: " + text : error.message);
  });
}

async function disconnected(url) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(300) });
    } catch (error) {
      if (error.cause?.code === "ECONNREFUSED" || error.cause?.code === "ECONNRESET") return;
    }
    await wait(100);
  }
  assert.fail("The locked desktop service still accepts HTTP connections");
}

async function eventually(check, message, attempts = 50) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await check()) return;
    await wait(100);
  }
  assert.fail(message);
}

async function controlSnapshot(page) {
  return page.evaluate(() => {
    const group = document.querySelector(".window-controls");
    const find = (label) => [...group.querySelectorAll("button")]
      .find((button) => button.getAttribute("aria-label") === label);
    const read = (element, properties) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
    };
    const readButton = (button) => {
      const rect = button.getBoundingClientRect();
      return {
        ...read(button, [
          "display", "align-items", "justify-items", "width", "height", "padding-top", "padding-left",
          "border-top-width", "border-top-style", "border-top-color", "border-radius", "background-color",
          "background-image", "color", "cursor", "font-weight", "transition-property", "outline-style",
          "outline-width", "outline-color", "outline-offset", "-webkit-app-region",
        ]),
        rect: [rect.width, rect.height],
        svg: read(button.querySelector("svg"), ["width", "height", "stroke-width", "stroke", "fill", "flex-shrink"]),
      };
    };
    const rect = group.getBoundingClientRect();
    const active = document.activeElement;
    const activeStyle = getComputedStyle(active);
    return {
      group: {
        ...read(group, [
          "position", "display", "gap", "padding-top", "padding-left", "border-top-width", "border-top-color",
          "border-radius", "background-color", "background-image", "box-shadow", "color", "z-index", "-webkit-app-region",
        ]),
        top: rect.top,
        right: window.innerWidth - rect.right,
        rect: [rect.width, rect.height],
      },
      minimize: readButton(find("Свернуть")),
      close: readButton(find("Закрыть Plane")),
      active: active?.id || active?.tagName,
      focus: {
        visible: Boolean(active?.matches?.(":focus-visible")),
        outline: activeStyle.outline,
        offset: activeStyle.outlineOffset,
      },
    };
  });
}

async function hoverControl(page, label) {
  const control = page.locator(`.window-controls button[aria-label="${label}"]`);
  await control.hover();
  await wait(250);
  return control.evaluate((button) => {
    const style = getComputedStyle(button);
    return { background: style.background, border: style.borderColor, color: style.color };
  });
}

async function windowMinimized(app) {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMinimized() ?? false);
}

async function restoreWindow(app) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  await eventually(async () => !(await windowMinimized(app)), "The desktop window did not restore");
}

test("packaged Windows application opens an isolated catalogue at 125% and 150%", {
  skip: process.platform !== "win32",
  timeout: 90_000,
}, async (t) => {
  assert.ok((await readdir("release")).some((file) => /^Plane-Setup-.*-x64\.exe$/i.test(file)));
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  await access(executablePath);
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  try {
    backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    for (const [index, name] of ["Первый тестовый", "Второй тестовый"].entries()) {
      const id = String(101 + index);
      backups.save({
        id, name, premium: false, sessionHealth: { state: "active", checkedAt: 123 },
      }, writeStringSession(fixtureSession(index + 1)));
    }
  } finally {
    backups.close();
  }
  for (const scale of [1.25, 1.5]) {
    const app = await electron.launch({
      executablePath,
      args: [`--force-device-scale-factor=${scale}`],
      env: { ...process.env, PLANE_DATA_DIR: directory },
      timeout: 25_000,
    });
    try {
      const page = await app.firstWindow();
      await unlock(page, scale === 1.25);
      assert.equal(databaseKind(vaultPaths(directory).database), "protected");
      const second = page.getByRole("button", { name: /Второй тестовый/ }).first();
      await second.focus();
      await second.press("End");
      await page.getByRole("heading", { name: "Первый тестовый" }).waitFor();
      await page.getByRole("button", { name: /Первый тестовый/ }).first().press("Home");
      await page.getByRole("heading", { name: "Второй тестовый" }).waitFor();
      assert.equal(await page.evaluate(() => window.devicePixelRatio), scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await access(join(directory, "desktop"));
      if (scale === 1.25) {
        let finish;
        const resume = new Promise((resolve) => { finish = resolve; });
        const job = { id: "synthetic-refresh", total: 1, current: { id: "102", name: "Второй тестовый" }, results: [], done: false };
        await page.route("**/api/accounts/refresh", (route) => route.fulfill({ json: job, status: 202 }));
        await page.route("**/api/accounts/refresh/synthetic-refresh", async (route) => {
          await resume;
          await route.fulfill({ json: { ...job, current: null, results: [{ id: "102", state: "updated" }], done: true } });
        });
        try {
          await page.getByRole("button", { name: "Обновить все", exact: true }).click();
          await page.getByRole("button", { name: "Остановить" }).waitFor();
          await page.getByRole("button", { name: /Первый тестовый/ }).first().click();
          finish();
          await page.getByText("Результаты (1)").waitFor();
          await page.getByRole("heading", { name: "Первый тестовый" }).waitFor();
        } finally {
          finish();
        }
      }

      const prior = new URL("/api/accounts", page.url()).href;
      const exportUrl = new URL("/api/accounts/101/backup/session", page.url()).href;
      if (scale === 1.25) await page.getByRole("button", { name: "Заблокировать хранилище" }).click();
      else await app.evaluate(({ powerMonitor }) => powerMonitor.emit("suspend"));
      await page.waitForURL(/\/locked\.html$/);
      await disconnected(prior);
      await assert.rejects(() => fetch(exportUrl, { method: "POST", signal: AbortSignal.timeout(500) }));

      await page.getByLabel("Мастер-пароль", { exact: true }).fill("Wrong synthetic password");
      await page.getByRole("button", { name: "Разблокировать" }).click();
      await page.getByText(/Неверный мастер-пароль/).waitFor();
      await unlock(page, false);
      await page.getByRole("heading", { name: "Второй тестовый" }).waitFor();
    } finally {
      await app.close();
    }
  }
});

test("the locked screen reuses the main window controls and only minimizes or closes the real window", {
  skip: process.platform !== "win32",
  timeout: 65_000,
}, async (t) => {
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  await access(executablePath);
  const directory = await temporaryDirectory(t);
  const app = await electron.launch({
    executablePath, args: ["--force-device-scale-factor=1"],
    env: { ...process.env, PLANE_DATA_DIR: directory }, timeout: 25_000,
  });
  let exited = false;
  try {
    const page = await app.firstWindow();
    await page.waitForURL(/\/locked\.html$/);
    const controls = page.locator(".window-controls");
    await controls.waitFor();
    assert.equal(await page.getByRole("group", { name: "Управление окном" }).count(), 1);
    assert.deepEqual(
      await controls.locator("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
      ["Свернуть", "Закрыть Plane"],
    );
    assert.equal(await page.locator("header button").count(), 2);
    assert.equal(await page.locator("header").getByRole("button", { name: /Заблокировать|Развернуть|Восстановить|обновлен|Plane updates/ }).count(), 0);
    assert.deepEqual(await page.evaluate(() => ({
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content,
      inline: document.querySelectorAll("style,[style],script:not([src])").length,
      sheets: [...document.styleSheets].map((sheet) => new URL(sheet.href).pathname.split("/").pop()),
    })), {
      csp: "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'",
      inline: 0,
      sheets: ["window-controls.css", "locked.css"],
    });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll("[src],link[href]")]
      .every((element) => (element.src || element.href).startsWith("file://"))), true);

    const freeHeader = await page.evaluate(() => {
      const element = document.elementFromPoint(300, 25);
      return {
        region: getComputedStyle(document.querySelector("header")).getPropertyValue("-webkit-app-region"),
        free: element === document.querySelector("header") && getComputedStyle(element).getPropertyValue("-webkit-app-region") === "drag",
        group: getComputedStyle(document.querySelector(".window-controls")).getPropertyValue("-webkit-app-region"),
        buttons: [...document.querySelectorAll(".window-controls button")]
          .map((button) => getComputedStyle(button).getPropertyValue("-webkit-app-region")),
      };
    });
    assert.deepEqual(freeHeader, { region: "drag", free: true, group: "no-drag", buttons: ["no-drag", "no-drag"] });

    const firstLock = await controlSnapshot(page);
    assert.deepEqual(firstLock.minimize.rect, [30, 27]);
    assert.deepEqual(firstLock.close.rect, [30, 27]);
    assert.deepEqual(firstLock.group.rect, [70, 35]);
    assert.equal(firstLock.group.top, 15);
    assert.equal(firstLock.group.right, 17);
    assert.equal(firstLock.group["-webkit-app-region"], "no-drag");
    assert.equal(firstLock.minimize["background-color"], "rgba(0, 0, 0, 0)");
    assert.equal(firstLock.minimize["background-image"], "none");
    assert.equal(firstLock.minimize["border-radius"], "10px");
    assert.equal(firstLock.minimize.svg.width, "13px");
    assert.equal(firstLock.minimize.svg["stroke-width"], "1.7px");

    const lockHover = {
      close: await hoverControl(page, "Закрыть Plane"),
      minimize: await hoverControl(page, "Свернуть"),
    };
    assert.equal(lockHover.close.background, "rgba(255, 108, 130, 0.19) none repeat scroll 0% 0% / auto padding-box border-box");
    assert.equal(lockHover.close.border, "rgba(255, 192, 202, 0.263)");
    assert.equal(lockHover.close.color, "rgb(255, 228, 232)");
    assert.notDeepEqual(lockHover.close, lockHover.minimize);

    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      globalThis.planeMinimizeCalls = 0;
      const minimize = window.minimize.bind(window);
      window.minimize = () => {
        globalThis.planeMinimizeCalls += 1;
        return minimize();
      };
    });
    await page.waitForFunction(() => document.activeElement?.id === "password");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "close");
    const lockCloseFocus = (await controlSnapshot(page)).focus;
    assert.equal(lockCloseFocus.visible, true);
    assert.equal(lockCloseFocus.outline, "rgb(201, 193, 255) solid 2px");
    assert.equal(lockCloseFocus.offset, "-2px");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "minimize");
    const lockMinimizeFocus = (await controlSnapshot(page)).focus;
    assert.deepEqual(lockMinimizeFocus, lockCloseFocus);

    await page.keyboard.press("Enter");
    await eventually(() => windowMinimized(app), "Enter on the locked minimize button did not minimize the window");
    assert.equal(await app.evaluate(() => globalThis.planeMinimizeCalls), 1);
    await restoreWindow(app);
    await page.locator("#minimize").focus();
    await page.keyboard.press("Space");
    await eventually(() => windowMinimized(app), "Space on the locked minimize button did not minimize the window");
    assert.equal(await app.evaluate(() => globalThis.planeMinimizeCalls), 2);
    await restoreWindow(app);
    await page.locator("#minimize").click();
    await eventually(() => windowMinimized(app), "Clicking the locked minimize button did not minimize the window");
    assert.equal(await app.evaluate(() => globalThis.planeMinimizeCalls), 3);
    await restoreWindow(app);

    await unlock(page, true);
    await page.locator(".window-controls").waitFor();
    await wait(300);
    const main = await controlSnapshot(page);
    const withoutFocus = ({ active, focus, ...snapshot }) => snapshot;
    const { group: firstGroup, ...firstButtons } = withoutFocus(firstLock);
    const { group: mainGroup, ...mainButtons } = withoutFocus(main);
    assert.deepEqual(firstButtons, mainButtons);
    assert.deepEqual(
      { ...firstGroup, rect: firstGroup.rect[1] },
      { ...mainGroup, rect: mainGroup.rect[1] },
    );
    const mainHover = {
      close: await hoverControl(page, "Закрыть Plane"),
      minimize: await hoverControl(page, "Свернуть"),
    };
    assert.deepEqual(lockHover, mainHover);

    await page.evaluate(() => document.activeElement?.blur());
    let focused = "";
    for (let index = 0; index < 10 && focused !== "Свернуть"; index++) {
      await page.keyboard.press("Tab");
      focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || "");
    }
    assert.equal(focused, "Свернуть");
    assert.deepEqual((await controlSnapshot(page)).focus, lockMinimizeFocus);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Закрыть Plane");
    assert.deepEqual((await controlSnapshot(page)).focus, lockCloseFocus);

    await page.getByRole("button", { name: "Заблокировать хранилище" }).click();
    await page.waitForURL(/\/locked\.html$/);
    await page.locator(".window-controls").waitFor();
    assert.deepEqual(
      await controls.locator("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
      ["Свернуть", "Закрыть Plane"],
    );
    assert.deepEqual(withoutFocus(await controlSnapshot(page)), withoutFocus(firstLock));

    const process = app.process();
    const closed = new Promise((resolve) => process.once("exit", resolve));
    await page.locator("#close").click();
    await Promise.race([closed, wait(5_000)]);
    assert.notEqual(process.exitCode, null, "Clicking the locked close button did not close the real window");
    exited = true;
  } finally {
    if (!exited) await app.close();
  }
});

test("the packaged empty catalogue can acknowledge an unknown Telegram pause without restarting any operation", {
  skip: process.platform !== "win32",
  timeout: 45_000,
}, async (t) => {
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  try {
    backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    backups.setUnknownPause(Date.now() - 1_000);
  } finally {
    backups.close();
  }
  const app = await electron.launch({
    executablePath, env: { ...process.env, PLANE_DATA_DIR: directory }, timeout: 25_000,
  });
  try {
    const page = await app.firstWindow();
    const writes = [];
    page.on("request", (request) => {
      if (request.method() === "POST") writes.push(new URL(request.url()).pathname);
    });
    await unlock(page, true);
    await page.getByRole("heading", { name: "Аккаунты Telegram" }).waitFor();
    const resume = page.getByRole("button", { name: "Возобновить вручную" });
    page.once("dialog", (dialog) => dialog.dismiss());
    await resume.click();
    assert.deepEqual(writes, []);
    page.once("dialog", (dialog) => dialog.accept());
    await resume.click();
    await resume.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(async () => (await (await fetch("/api/config")).json()).pause), null);
    assert.deepEqual(writes, ["/api/telegram/pause/acknowledge"]);
  } finally {
    await app.close();
  }
});

test("the installed application shows plain release history only after a manual check", {
  skip: process.platform !== "win32",
  timeout: 55_000,
}, async (t) => {
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  await assert.rejects(access(join(dirname(executablePath), "resources", "app-update.yml")), { code: "ENOENT" });
  const directory = await temporaryDirectory(t);
  const app = await electron.launch({
    executablePath, env: { ...process.env, PLANE_DATA_DIR: directory }, timeout: 25_000,
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ session, shell }) => {
      const observed = globalThis.releaseSmoke = { requests: [], opened: [] };
      session.defaultSession.protocol.handle("https", (request) => {
        observed.requests.push(request.url);
        if (observed.requests.length > 1) return new Response(null, { status: 503 });
        return Response.json([
          { tag_name: "v90.0.0", draft: false, prerelease: false, published_at: "2026-01-02T10:00:00Z",
            body: '<img src="https://example.invalid/release">\n[Link](https://example.invalid/)' },
          { tag_name: "v1.0.0", draft: false, prerelease: false, published_at: "2026-01-01T10:00:00Z",
            body: "Earlier release" },
        ]);
      });
      shell.openExternal = async (url) => { observed.opened.push(url); };
    });
    assert.equal(await page.evaluate(() => window.planeDesktop.checkReleases()), null);
    await unlock(page, true);
    const language = page.getByRole("combobox");
    await language.selectOption("en");
    await page.getByRole("button", { name: "Plane updates", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Plane updates" });
    await modal.getByText("Never checked").waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.releaseSmoke.requests), []);
    await modal.getByRole("button", { name: "Check for updates" }).click();
    await modal.getByRole("heading", { name: "Version history" }).waitFor();
    assert.equal(await modal.locator(".release-history p").first().textContent(),
      '<img src="https://example.invalid/release">\n[Link](https://example.invalid/)');
    assert.equal(await modal.locator(".release-history img, .release-history a").count(), 0);
    await modal.getByText("1.0.0", { exact: true }).click();
    await modal.getByText("Earlier release").waitFor();
    const checkedAt = await modal.locator(".release-status dd").last().textContent();
    await modal.getByRole("button", { name: "Check for updates" }).click();
    await modal.getByRole("alert").getByText("Could not reach GitHub. Try again later.").waitFor();
    assert.equal(await modal.locator(".release-status dd").last().textContent(), checkedAt);
    await modal.getByRole("button", { name: "Open GitHub Releases" }).click();
    await modal.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Заблокировать хранилище" }).click();
    await unlock(page, false);
    await page.getByRole("button", { name: "Update available" }).waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.releaseSmoke), {
      requests: Array(2).fill("https://api.github.com/repos/Hjgyhfyh/Plane/releases?per_page=20"),
      opened: ["https://github.com/Hjgyhfyh/Plane/releases"],
    });
  } finally {
    await app.close();
  }
});

test("the packaged sign-in tab only reveals a selected code briefly and cancels hidden work", {
  skip: process.platform !== "win32",
  timeout: 55_000,
}, async (t) => {
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  try {
    backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    backups.save({ id: "101", name: "Synthetic sign-in profile" }, writeStringSession(fixtureSession()));
  } finally { backups.close(); }
  const app = await electron.launch({
    executablePath, env: { ...process.env, PLANE_DATA_DIR: directory }, timeout: 25_000,
  });
  let releaseLate;
  let markLateStarted;
  const lateStarted = new Promise((resolve) => { markLateStarted = resolve; });
  try {
    const page = await app.firstWindow();
    const time = Date.now();
    await page.clock.install({ time });
    let checks = 0;
    let reveals = 0;
    let flooded = false;
    await page.route("**/api/accounts/*/login-messages", (route) => {
      checks++;
      return flooded ? route.fulfill({ status: 429, json: { code: "FLOOD_WAIT", retryAt: time + 300_000 } })
        : route.fulfill({ json: { events: [{ id: 17, type: "login_code", receivedAt: time - 42_000, canReveal: true }] } });
    });
    await page.route("**/api/accounts/*/login-messages/reveal", async (route) => {
      assert.deepEqual(route.request().postDataJSON(), { id: 17 });
      reveals++;
      if (reveals === 2) await new Promise((resolve) => { releaseLate = resolve; markLateStarted(); });
      await route.fulfill({ json: { code: "12345" } }).catch(() => {});
    });

    await unlock(page, true);
    await page.getByRole("heading", { name: "Synthetic sign-in profile" }).waitFor();
    const language = page.locator(".app-language");
    for (const [locale, title] of [["es", "Eventos de inicio de sesión"], ["zh-CN", "登录事件"], ["en", "Sign-in events"]]) {
      await language.selectOption(locale);
      await page.getByRole("button", { name: title, exact: true }).waitFor();
    }
    await page.getByRole("button", { name: "Sign-in events" }).click();
    await page.getByRole("button", { name: "Start checking" }).waitFor();
    assert.equal(checks, 0);
    assert.equal(reveals, 0);
    await page.getByText("Local sign-in history", { exact: true }).click();
    const optIn = page.getByRole("checkbox", { name: "Keep history" });
    assert.equal(await optIn.isChecked(), false);
    await optIn.click();
    await page.getByText("The history is empty.").waitFor();
    assert.equal(await optIn.isChecked(), true);
    await optIn.click();
    await page.getByText("The history is empty.").waitFor({ state: "hidden" });
    const historyPath = "**/api/accounts/101/login-history";
    let writeFailed = false;
    await page.route(historyPath, (route) => {
      if (route.request().method() === "GET") return route.fallback();
      writeFailed = true;
      return route.fulfill({ status: 503, json: {} });
    });
    const refreshedHistory = page.waitForResponse((response) => writeFailed &&
      response.url().endsWith("/api/accounts/101/login-history") && response.request().method() === "GET");
    await optIn.click();
    await (await refreshedHistory).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.getByText("Could not open or change the local history.").isVisible(), true);
    assert.equal(await optIn.isChecked(), false);
    await page.unroute(historyPath);
    await page.getByText("Local sign-in history", { exact: true }).click();

    await page.getByRole("button", { name: "Start checking" }).click();
    const show = page.getByRole("button", { name: "Show code", exact: true });
    await show.waitFor();
    assert.match(await page.locator(".login-message time").textContent(), /^Received .+ ago$/);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isContentProtected()), true);
    assert.equal(await page.locator(".login-secret").count(), 0);
    await show.click();
    const secret = page.locator(".login-secret");
    await secret.waitFor();
    assert.equal(await secret.textContent(), "12345");
    assert.equal(await secret.evaluate((node) => getComputedStyle(node).userSelect), "none");
    assert.equal(await secret.evaluate((node) => node.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true }))), false);
    await page.clock.fastForward(15_100);
    await secret.waitFor({ state: "detached" });

    await show.click();
    await lateStarted;
    await page.getByRole("button", { name: "Retrieving code…" }).waitFor();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.getByText("Checking stopped when the window was hidden.").waitFor();
    const prior = checks;
    releaseLate?.();
    await page.clock.fastForward(30_000);
    assert.equal(await secret.count(), 0);
    assert.equal(checks, prior);
    await page.evaluate(() => { delete document.hidden; });
    flooded = true;
    await page.getByRole("button", { name: "Start checking" }).click();
    await page.getByText(/^Telegram has paused requests until/).waitFor();
    await page.clock.fastForward(20_000);
    assert.equal(checks, prior + 1);
    await page.getByRole("button", { name: "Profile", exact: true }).click();
    assert.equal(await page.locator(".login-messages").count(), 0);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isContentProtected()), false);
  } finally {
    releaseLate?.();
    await app.close();
  }
});

test("failed desktop phone authorization and backup import clear entered secrets", {
  skip: process.platform !== "win32", timeout: 45_000,
}, async (t) => {
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  try { backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash); } finally { backups.close(); }
  const app = await electron.launch({ executablePath, env: { ...process.env, PLANE_DATA_DIR: directory }, timeout: 25_000 });
  try {
    const page = await app.firstWindow();
    await page.route("**/api/phone/start", (route) => route.fulfill({ json: { id: "synthetic-flow", stage: "password" } }));
    await page.route("**/api/phone/verify", (route) => route.fulfill({ status: 401, json: { error: "Synthetic password error" } }));
    await page.route("**/api/phone/cancel", (route) => route.fulfill({ status: 204 }));
    await page.route("**/api/import/backups", (route) => route.fulfill({ status: 400, json: { error: "Synthetic tdata error" } }));
    await unlock(page, true);
    await page.getByRole("button", { name: "Добавить аккаунт" }).click();
    await page.getByLabel("Номер телефона").fill("+12025550123");
    await page.getByRole("button", { name: "Получить код" }).click();
    const password = page.getByLabel("Пароль двухэтапной проверки");
    await password.fill("synthetic-2fa");
    await page.getByRole("button", { name: "Подтвердить" }).click();
    await page.getByRole("alert").getByText("Synthetic password error").waitFor();
    assert.equal(await password.inputValue(), "");
    await page.getByRole("button", { name: "Файлы и папки" }).click();
    await page.getByLabel("Выбрать файлы").setInputFiles({
      name: "synthetic.session", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic fixture"),
    });
    const passcode = page.getByLabel("Локальный пароль tdata, если задан");
    await passcode.fill("synthetic-tdata");
    await page.getByRole("dialog").getByRole("button", { name: "Добавить аккаунты" }).click();
    await page.getByRole("alert").getByText("Synthetic tdata error").waitFor();
    assert.equal(await passcode.inputValue(), "");
  } finally { await app.close(); }
});
