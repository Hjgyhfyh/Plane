import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { readStringSession, writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, fixtureSession } from "./fixtures.js";

async function launchBrowser() {
  for (const options of [{}, { channel: "msedge" }, { channel: "chrome" }]) {
    try {
      return await chromium.launch(options);
    } catch {
      // Try the next installed Chromium-based browser.
    }
  }
  return null;
}

/** @param {any} state */
function fakeTwoFactorClient(state) {
  return () => {
    let session;
    return {
      async importSession(value) {
        session = typeof value === "string" ? readStringSession(value) : value;
      },
      async exportSession() {
        return writeStringSession(session ?? fixtureSession(1));
      },
      async destroy() {},
      withParams() {
        return {
          async call({ _ }) {
            if (_ !== "account.getPassword") throw new Error("Unexpected RPC call: " + _);
            if (state.failGet) throw new Error("SYNTHETIC_2FA_FAILURE");
            state.gets++;
            return {
              _: "account.password",
              hasPassword: state.hasPassword,
              hint: state.hint,
              hasRecovery: false,
              srpB: new Uint8Array([1, 2, 3]),
              srpId: 42,
            };
          },
          async enableCloudPassword(params) {
            state.operations.push({ method: "enable", params });
            state.hasPassword = true;
            state.hint = params.hint ?? "";
          },
          async changeCloudPassword(params) {
            if (params.currentPassword !== state.currentPassword) {
              throw Object.assign(new Error("PASSWORD_HASH_INVALID"), { code: 400, text: "PASSWORD_HASH_INVALID" });
            }
            state.operations.push({ method: "change", params });
            state.hint = params.hint ?? "";
          },
          async removeCloudPassword(password) {
            if (password !== state.currentPassword) {
              throw Object.assign(new Error("PASSWORD_HASH_INVALID"), { code: 400, text: "PASSWORD_HASH_INVALID" });
            }
            state.operations.push({ method: "remove", params: { password } });
            state.hasPassword = false;
            state.hint = "";
          },
        };
      },
    };
  };
}

test("2FA dialog enables and changes the password through the account card", { timeout: 180_000 }, async (t) => {
  const browser = await launchBrowser();
  if (!browser) return t.skip("No Chromium-based browser is available for the 2FA UI test");
  const directory = await mkdtemp(join(tmpdir(), "plane-2fa-ui-"));
  const state = { hasPassword: false, hint: "", gets: 0, operations: [], currentPassword: "old-synthetic-pass", failGet: false };
  let server;
  try {
    const backups = openBackups(directory);
    try {
      backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
      backups.save({
        id: "101", name: "Синтетический профиль", twoFactor: false,
        sessionHealth: { state: "active", checkedAt: 123 },
      }, writeStringSession(fixtureSession(1)), { twoFactor: 123 });
    } finally {
      backups.close();
    }
    server = await startPlane({ directory, port: 0, clientFactory: fakeTwoFactorClient(state) });
    const url = `http://127.0.0.1:${server.address().port}`;
    const context = await browser.newContext({ viewport: { width: 970, height: 714 } });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await page.locator(".two-factor-manage").waitFor();
      assert.equal(await page.locator(".two-factor-status").textContent(), "Выключена");
      assert.equal(await page.locator(".two-factor-manage").getAttribute("aria-label"), "Настроить 2FA");

      await page.locator(".two-factor-manage").click();
      const dialog = page.locator("dialog[open]");
      await dialog.waitFor();
      await dialog.getByRole("heading", { name: "Установка 2FA" }).waitFor();
      assert.equal(state.gets, 1);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "newPassword");

      await dialog.locator('input[name="newPassword"]').fill("short");
      await dialog.locator('input[name="confirmPassword"]').fill("short");
      await dialog.getByRole("button", { name: "Включить 2FA" }).click();
      await dialog.getByRole("alert").getByText("не менее 8 символов").waitFor();
      assert.equal(state.operations.length, 0);

      const password = "synthetic-2fa-pass-1";
      await dialog.locator('input[name="newPassword"]').fill(password);
      await dialog.locator('input[name="confirmPassword"]').fill("other-pass-123");
      await dialog.getByRole("button", { name: "Включить 2FA" }).click();
      await dialog.getByRole("alert").getByText("Пароли не совпадают.").waitFor();
      assert.equal(state.operations.length, 0);

      await dialog.locator('input[name="confirmPassword"]').fill(password);
      await dialog.locator('input[name="hint"]').fill("  pet name  ");
      await dialog.getByRole("button", { name: "Включить 2FA" }).click();
      await page.locator("output", { hasText: "Двухэтапная проверка включена." }).waitFor();
      await page.waitForFunction(() => !document.querySelector("dialog[open]"));
      assert.deepEqual(state.operations, [{ method: "enable", params: { password, hint: "pet name" } }]);
      assert.equal(await page.locator(".two-factor-status").textContent(), "Включена");
      assert.equal(await page.locator(".two-factor-manage").getAttribute("aria-label"), "Изменить пароль 2FA");

      await page.locator(".two-factor-manage").click();
      await dialog.waitFor();
      await dialog.getByRole("heading", { name: "Смена пароля 2FA" }).waitFor();
      assert.equal(state.gets, 3);
      assert.equal(await dialog.locator('input[name="hint"]').inputValue(), "pet name");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "currentPassword");

      await dialog.locator('input[name="currentPassword"]').fill("wrong-current");
      await dialog.locator('input[name="newPassword"]').fill("new-synthetic-pass-2");
      await dialog.locator('input[name="confirmPassword"]').fill("new-synthetic-pass-2");
      await dialog.getByRole("button", { name: "Сменить пароль" }).click();
      await dialog.getByRole("alert").getByText("Неверный пароль двухэтапной проверки.").waitFor();
      assert.equal(await dialog.locator('input[name="currentPassword"]').inputValue(), "wrong-current");
      assert.equal(await dialog.locator('input[name="newPassword"]').inputValue(), "new-synthetic-pass-2");
      assert.equal(await dialog.locator('input[name="confirmPassword"]').inputValue(), "new-synthetic-pass-2");
      assert.equal(state.operations.length, 1);

      state.failGet = true;
      await dialog.locator("button.remove").click();
      await page.waitForFunction(() => !document.querySelector("dialog[open]"));
      await page.locator(".two-factor-manage").click();
      await dialog.waitFor();
      await page.getByRole("alert").waitFor();
      state.failGet = false;
      await page.getByRole("button", { name: "Повторить" }).click();
      await dialog.getByRole("heading", { name: "Смена пароля 2FA" }).waitFor();
      assert.equal(await dialog.locator('input[name="hint"]').inputValue(), "pet name");

      await dialog.locator('input[name="currentPassword"]').fill(state.currentPassword);
      await dialog.locator('input[name="newPassword"]').fill("new-synthetic-pass-2");
      await dialog.locator('input[name="confirmPassword"]').fill("new-synthetic-pass-2");
      await dialog.locator('input[name="hint"]').fill("new pet");
      await dialog.getByRole("button", { name: "Сменить пароль" }).click();
      await page.locator("output", { hasText: "Пароль двухэтапной проверки изменён." }).waitFor();
      await page.waitForFunction(() => !document.querySelector("dialog[open]"));
      assert.deepEqual(state.operations.at(-1), {
        method: "change",
        params: { currentPassword: state.currentPassword, newPassword: "new-synthetic-pass-2", hint: "new pet" },
      });
      const response = await fetch(`${url}/api/accounts`);
      const profiles = await response.json();
      assert.equal(profiles[0].twoFactor, true);

      await page.locator(".two-factor-manage").click();
      await dialog.waitFor();
      await dialog.getByRole("heading", { name: "Смена пароля 2FA" }).waitFor();
      await dialog.getByRole("button", { name: "Отключить 2FA" }).click();
      await dialog.getByRole("heading", { name: "Отключение 2FA" }).waitFor();
      await dialog.getByRole("button", { name: "Назад" }).click();
      await dialog.getByRole("heading", { name: "Смена пароля 2FA" }).waitFor();
      await dialog.getByRole("button", { name: "Отключить 2FA" }).click();
      await dialog.getByRole("heading", { name: "Отключение 2FA" }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "currentPassword");

      await dialog.locator('input[name="currentPassword"]').fill("wrong-current");
      await dialog.getByRole("button", { name: "Отключить 2FA" }).click();
      await dialog.getByRole("alert").getByText("Неверный пароль двухэтапной проверки.").waitFor();
      assert.equal(await dialog.locator('input[name="currentPassword"]').inputValue(), "wrong-current");
      assert.equal(state.hasPassword, true);

      await dialog.locator('input[name="currentPassword"]').fill(state.currentPassword);
      await dialog.getByRole("button", { name: "Отключить 2FA" }).click();
      await page.locator("output", { hasText: "Двухэтапная проверка отключена." }).waitFor();
      await page.waitForFunction(() => !document.querySelector("dialog[open]"));
      assert.deepEqual(state.operations.at(-1), { method: "remove", params: { password: state.currentPassword } });
      assert.equal(state.hasPassword, false);
      assert.equal(await page.locator(".two-factor-status").textContent(), "Выключена");
      assert.equal(await page.locator(".two-factor-manage").getAttribute("aria-label"), "Настроить 2FA");
      const afterRemove = await (await fetch(`${url}/api/accounts`)).json();
      assert.equal(afterRemove[0].twoFactor, false);
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
    await server?.shutdown();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
