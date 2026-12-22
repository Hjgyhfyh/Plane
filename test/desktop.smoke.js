import assert from "node:assert/strict";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { _electron as electron } from "playwright";
import { openBackups } from "../backups.js";
import { databaseKind, vaultPaths } from "../vault-paths.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";
import { writeStringSession } from "@mtcute/core/utils.js";

const masterPassword = "Synthetic Windows test password";

async function clickLocalized(page, role, names) {
  for (const name of names) {
    const control = page.getByRole(role, { name, exact: true });
    if (await control.count()) return control.first().click();
  }
  throw new Error(`Control not found: ${names.join(", ")}`);
}

async function unlock(page, setup) {
  await page.waitForURL(/\/locked\.html$/);
  await page.getByLabel(/^Мастер-пароль$|^Master password$/).fill(masterPassword);
  if (setup) {
    await page.getByLabel(/^Повторите мастер-пароль$|^Repeat master password$|^Confirm master password$/).fill(masterPassword);
  }
  await clickLocalized(page, "button", setup
    ? ["Создать хранилище", "Create vault", "Create storage"]
    : ["Разблокировать", "Unlock", "Unlock vault"]);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/, { timeout: 15_000 }).catch(async (error) => {
    const text = await page.locator("#error").textContent().catch(() => "");
    throw new Error(text ? "Desktop unlock failed: " + text : error.message);
  });
}

async function selectLanguage(page, locale) {
  const control = page.locator(".app-language").first();
  await control.waitFor();
  if (await control.evaluate((node) => node.tagName === "SELECT")) {
    await control.selectOption(locale);
    return;
  }
  await control.click();
  const option = page.locator(
    `[role="option"][lang="${locale}"], [role="option"][data-locale="${locale}"], [role="menuitem"][lang="${locale}"]`,
  ).first();
  await option.click();
}

async function lockVault(page) {
  const controls = page.locator(".window-controls");
  for (const name of ["Заблокировать хранилище", "Lock vault", "Lock storage"]) {
    const button = controls.getByRole("button", { name, exact: true });
    if (await button.count()) return button.first().click();
  }
  const localized = controls.getByRole("button", { name: /^(Lock\b|Bloquear\b|锁定)/ });
  if (await localized.count()) return localized.first().click();
  return controls.getByRole("button").nth(1).click();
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
      await page.getByRole("button", { name: /Первый тестовый/ }).first().press("ArrowUp");
      await page.getByRole("heading", { name: "Второй тестовый" }).waitFor();
      await page.getByRole("button", { name: /Второй тестовый/ }).first().press("ArrowDown");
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
      if (scale === 1.25) await lockVault(page);
      else await app.evaluate(({ powerMonitor }) => powerMonitor.emit("suspend"));
      await page.waitForURL(/\/locked\.html$/);
      await disconnected(prior);
      await assert.rejects(() => fetch(exportUrl, { method: "POST", signal: AbortSignal.timeout(500) }));

      await page.getByLabel(/^Мастер-пароль$|^Master password$/).fill("Wrong synthetic password");
      await clickLocalized(page, "button", ["Разблокировать", "Unlock", "Unlock vault"]);
      await page.getByText(/Неверный мастер-пароль|Incorrect master password|Wrong master password/i).waitFor();
      await unlock(page, false);
      await page.getByRole("heading", { name: "Второй тестовый" }).waitFor();
    } finally {
      await app.close();
    }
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
    await selectLanguage(page, "en");
    await page.getByRole("button", { name: "Plane updates", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Plane updates" });
    await modal.getByText("Never checked").waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.releaseSmoke.requests), []);
    await modal.getByRole("button", { name: "Check for updates" }).click();
    await modal.getByRole("heading", { name: "Version history" }).waitFor();
    const history = modal.locator(".release-history");
    await history.waitFor();
    assert.equal(await history.locator("img, a[href]").count(), 0);
    assert.match(await history.textContent(), /example\.invalid/);
    assert.equal(await modal.locator(".release-history img, .release-history a").count(), 0);
    await modal.getByText("1.0.0", { exact: true }).click();
    await modal.getByText("Earlier release").waitFor();
    const checkedAt = await modal.locator(".release-status dd").last().textContent();
    await modal.getByRole("button", { name: "Check for updates" }).click();
    await modal.getByRole("alert").getByText("Could not reach GitHub. Try again later.").waitFor();
    assert.equal(await modal.locator(".release-status dd").last().textContent(), checkedAt);
    await modal.getByRole("button", { name: "Open GitHub Releases" }).click();
    await modal.getByRole("button", { name: "Close" }).click();
    await lockVault(page);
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
    for (const [locale, title] of [["es", "Eventos de inicio de sesión"], ["zh-CN", "登录事件"], ["en", "Sign-in events"]]) {
      await selectLanguage(page, locale);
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
    await page.evaluate(() => { Reflect.deleteProperty(document, "hidden"); });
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

test("the installed application persists the appearance theme on the lock screen and after restart", {
  skip: process.platform !== "win32",
  timeout: 75_000,
}, async (t) => {
  const executablePath = resolve(process.env.PLANE_TEST_EXECUTABLE ?? "release/win-unpacked/Plane.exe");
  await access(executablePath);
  const directory = await temporaryDirectory(t);
  const settingsFile = join(directory, "app-settings.json");
  const launch = () => electron.launch({
    executablePath, env: { ...process.env, PLANE_DATA_DIR: directory }, timeout: 25_000,
  });
  const windowColor = (app) => app.evaluate(({ BrowserWindow }) =>
    String(BrowserWindow.getAllWindows()[0].getBackgroundColor()).toLowerCase());
  const pageColor = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const pageTheme = (page) => page.evaluate(() => document.documentElement.dataset.theme);

  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.waitForURL(/\/locked\.html$/);
    assert.equal(await pageTheme(page), "mono");
    assert.equal(await pageColor(page), "rgb(18, 18, 18)");
    assert.match(await windowColor(app), /121212/);
    await unlock(page, true);
    await page.getByRole("heading", { name: "Подключить Telegram" }).waitFor();

    const writes = [];
    page.on("request", (request) => {
      if (!["GET", "HEAD"].includes(request.method())) writes.push(new URL(request.url()).pathname);
    });
    await page.locator(".api-settings-button").click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.locator(".api-form").count(), 0);
    assert.equal(await dialog.getByRole("radio", { name: "Чёрно-белая" }).isChecked(), true);
    await dialog.getByRole("radio", { name: "Фиолетовая" }).check({ force: true });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "violet");
    await page.waitForFunction(() => document.querySelector(".appearance-section")?.getAttribute("aria-busy") === "false");
    assert.equal(await dialog.getByRole("radio", { name: "Фиолетовая" }).isChecked(), true);
    assert.equal(await dialog.locator(".theme-swatch-check").count(), 1);
    assert.deepEqual(writes, []);
    assert.match(await windowColor(app), /11121e/);
    assert.deepEqual(JSON.parse(await readFile(settingsFile, "utf8")), { theme: "violet" });

    await page.getByRole("button", { name: "Заблокировать хранилище" }).click();
    await page.waitForURL(/\/locked\.html$/);
    assert.equal(await pageTheme(page), "violet");
    assert.equal(await pageColor(page), "rgb(17, 18, 30)");
  } finally {
    await app.close();
  }

  app = await launch();
  try {
    let page = await app.firstWindow();
    await page.waitForURL(/\/locked\.html$/);
    assert.equal(await pageTheme(page), "violet");
    assert.equal(await pageColor(page), "rgb(17, 18, 30)");
    assert.match(await windowColor(app), /11121e/);
    await unlock(page, false);
    await page.getByRole("heading", { name: "Подключить Telegram" }).waitFor();
    assert.equal(await pageTheme(page), "violet");
  } finally {
    await app.close();
  }

  await writeFile(settingsFile, JSON.stringify({ theme: "neon" }));
  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.waitForURL(/\/locked\.html$/);
    assert.equal(await pageTheme(page), "mono");
    assert.equal(await pageColor(page), "rgb(18, 18, 18)");
    assert.match(await windowColor(app), /121212/);
    await unlock(page, false);
    await page.getByRole("heading", { name: "Подключить Telegram" }).waitFor();
    await page.locator(".api-settings-button").click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("radio", { name: "Чёрно-белая" }).isChecked(), true);
    assert.equal(await dialog.locator(".theme-swatch-check").count(), 1);
  } finally {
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
