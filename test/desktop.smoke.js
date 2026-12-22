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
