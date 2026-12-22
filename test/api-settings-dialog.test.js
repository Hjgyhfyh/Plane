import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, fixtureSession } from "./fixtures.js";

const longTitle = "Настройки Telegram API для длинного синтетического перевода заголовка без обрезания букв и горизонтальной прокрутки";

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

async function waitForSettledDialog(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
}

async function openSettings(page) {
  await page.locator(".api-settings-button").click();
  const dialog = page.getByRole("dialog", { name: "Настройки Telegram API" });
  await dialog.waitFor();
  await waitForSettledDialog(page);
  return dialog;
}

async function setTitle(page, value) {
  await page.evaluate((text) => {
    document.querySelector("dialog[open] #account-dialog-title").textContent = text;
  }, value);
}

function measureHeader(page) {
  return page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]");
    const heading = dialog.querySelector("#account-dialog-title");
    const close = dialog.querySelector("button.remove");
    const field = dialog.querySelector("form .account-field");
    const range = document.createRange();
    range.selectNodeContents(heading);
    const textRects = Array.from(range.getClientRects()).map((rect) => ({
      top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height,
    }));
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    };
    const dialogBox = box(dialog);
    const headingBox = box(heading);
    const closeBox = box(close);
    const fieldBox = box(field);
    const style = getComputedStyle(heading);
    return {
      dialog: dialogBox,
      heading: headingBox,
      close: closeBox,
      centerDelta: Math.abs((headingBox.top + headingBox.bottom) / 2 - (closeBox.top + closeBox.bottom) / 2),
      lineCount: textRects.length,
      textRects,
      textRight: Math.max(...textRects.map((rect) => rect.right)),
      fieldGap: fieldBox.top - Math.max(...textRects.map((rect) => rect.bottom)),
      dialogOverflowX: dialog.scrollWidth - dialog.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      headingOverflow: style.overflow,
      headingFont: style.fontFamily,
      headingLineHeight: style.lineHeight,
      closeName: close.getAttribute("aria-label"),
      devicePixelRatio: window.devicePixelRatio,
    };
  });
}

function assertInsideDialog(metrics, label) {
  assert.equal(metrics.headingOverflow, "visible", `${label}: heading must not clip glyphs`);
  assert.ok(Number.parseFloat(metrics.headingLineHeight) >= 20, `${label}: heading line box must be readable`);
  for (const rect of metrics.textRects) {
    assert.ok(rect.height >= 20, `${label}: heading line must have enough height`);
    assert.ok(rect.top >= metrics.dialog.top && rect.bottom <= metrics.dialog.bottom,
      `${label}: heading letters must stay inside the dialog`);
  }
  assert.ok(metrics.dialogOverflowX <= 1, `${label}: dialog must not scroll horizontally`);
  assert.ok(metrics.pageOverflowX <= 0, `${label}: page must not scroll horizontally`);
}

function assertSingleLine(metrics, label) {
  assert.equal(metrics.lineCount, 1, `${label}: the default title must fit on one line`);
  assert.ok(metrics.centerDelta <= 2,
    `${label}: heading and close button vertical centers differ by ${metrics.centerDelta.toFixed(2)}px`);
  assert.ok(metrics.heading.right <= metrics.close.left - 8,
    `${label}: heading must reserve space before the close button`);
  assert.ok(metrics.fieldGap >= 12, `${label}: heading must be separated from the first field (${metrics.fieldGap.toFixed(2)}px)`);
  assertInsideDialog(metrics, label);
}

function assertLongTitle(metrics, label) {
  assert.ok(metrics.lineCount > 1, `${label}: the long translation must wrap`);
  assert.ok(metrics.heading.right <= metrics.close.left - 8,
    `${label}: wrapped heading must leave room for the close button`);
  assert.ok(metrics.textRight <= metrics.close.left - 4,
    `${label}: wrapped text must not run under the close button`);
  assert.ok(metrics.fieldGap >= 8, `${label}: wrapped heading must stay separated from the first field`);
  assertInsideDialog(metrics, label);
}

async function assertOtherDialogUnchanged(page, label, action) {
  await action();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor();
  await waitForSettledDialog(page);
  const styles = await page.evaluate(() => {
    const open = document.querySelector("dialog[open]");
    const heading = open.querySelector("h2");
    const close = open.querySelector("button.remove");
    const headingStyle = getComputedStyle(heading);
    const closeStyle = getComputedStyle(close);
    return {
      headingMarginTop: headingStyle.marginTop,
      headingTextAlign: headingStyle.textAlign,
      closeTop: closeStyle.top,
      closeRight: closeStyle.right,
      closeName: close.getAttribute("aria-label"),
      hasSettingsHeader: Boolean(open.querySelector(".api-settings-header")),
    };
  });
  assert.equal(styles.hasSettingsHeader, false, `${label}: must not get the settings-only header wrapper`);
  assert.equal(styles.headingMarginTop, "12px", `${label}: dialog h2 margin must stay unchanged`);
  assert.equal(styles.closeTop, "16px", `${label}: shared .remove top must stay unchanged`);
  assert.equal(styles.closeRight, "16px", `${label}: shared .remove right must stay unchanged`);
  assert.equal(styles.closeName, "Закрыть", `${label}: close button must keep its accessible name`);
  assert.ok(styles.headingTextAlign === "left" || styles.headingTextAlign === "center");
  await page.evaluate(() => /** @type {HTMLDialogElement} */ (document.querySelector("dialog[open]")).close());
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
}

test("Telegram API settings dialog aligns its header across sizes, scales, fonts, focus and errors", {
  timeout: 180_000,
}, async (t) => {
  const browser = await launchBrowser();
  if (!browser) return t.skip("No Chromium-based browser is available for the UI regression test");
  const directory = await mkdtemp(join(tmpdir(), "plane-api-dialog-"));
  let server;
  try {
    const backups = openBackups(directory);
    try {
      backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
      backups.save({
        id: "101", name: "Синтетический профиль", premium: false,
        sessionHealth: { state: "active", checkedAt: 123 },
      }, writeStringSession(fixtureSession(1)));
    } finally {
      backups.close();
    }
    server = await startPlane({
      directory, port: 0,
      clientFactory: () => assert.fail("The settings UI test must never open a Telegram client"),
    });
    const url = `http://127.0.0.1:${server.address().port}`;

    for (const fallbackFont of [false, true]) {
      for (const scale of [1, 1.25, 1.5]) {
        const context = await browser.newContext({
          viewport: { width: 700, height: 535 },
          deviceScaleFactor: scale,
          reducedMotion: "reduce",
        });
        try {
          const page = await context.newPage();
          let abortedFonts = 0;
          if (fallbackFont) {
            await page.route(/\.woff2?(?:[?#]|$)/u, (route) => {
              abortedFonts++;
              return route.abort();
            });
          }
          await page.goto(url);
          await page.locator(".api-settings-button").waitFor();
          await page.evaluate(() => document.fonts.ready);
          assert.equal(await page.evaluate(() => document.fonts.check('23px "Manrope Variable"')), !fallbackFont,
            fallbackFont ? "Fallback context must render without the bundled font" : "Loaded context must have the bundled font");
          if (fallbackFont) assert.ok(abortedFonts > 0, "Fallback context must block the bundled font files");
          const mode = fallbackFont ? "fallback font" : "loaded font";

          if (scale === 1 && !fallbackFont) {
            const dialog = await openSettings(page);
            assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Закрыть",
              "Opening settings must focus the close button");
            assert.equal(await dialog.locator("button.remove").getAttribute("aria-label"), "Закрыть");
            await page.keyboard.press("Tab");
            assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "apiId",
              "Tab from the close button must move to the first field");
            await page.keyboard.press("Shift+Tab");
            assert.equal(await page.evaluate(() => document.activeElement?.className), "remove",
              "Shift+Tab must return to the close button");

            await page.locator('dialog[open] input[name="apiId"]').fill(fixtureCredentials.apiId);
            await page.locator('dialog[open] input[name="apiHash"]').fill(fixtureCredentials.apiHash);
            const failConfig = (route) => route.request().method() === "POST"
              ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Synthetic save error" }) })
              : route.fallback();
            await page.route("**/api/config", failConfig);
            await page.getByRole("button", { name: "Сохранить настройки" }).click();
            await page.getByRole("alert").getByText("Synthetic save error").waitFor();
            const failedMetrics = await measureHeader(page);
            assertSingleLine(failedMetrics, "API save error");
            await page.unroute("**/api/config", failConfig);
            await page.getByRole("button", { name: "Сохранить настройки" }).click();
            await page.locator("output", { hasText: "Настройки сохранены" }).waitFor();
            await page.waitForFunction(() => !document.querySelector("dialog[open]"));
            await page.waitForFunction(() => document.activeElement === document.querySelector(".api-settings-button"));

            await openSettings(page);
            await page.locator("dialog[open] button.remove").click();
            await page.waitForFunction(() => !document.querySelector("dialog[open]"));
            await page.waitForFunction(() => document.activeElement === document.querySelector(".api-settings-button"));

            await openSettings(page);
            await page.keyboard.press("Escape");
            await page.waitForFunction(() => !document.querySelector("dialog[open]"));
            await page.waitForFunction(() => document.activeElement === document.querySelector(".api-settings-button"));

            await assertOtherDialogUnchanged(page, "Add account dialog", () => page.locator("aside .add").click());
            await assertOtherDialogUnchanged(page, "Delete confirmation dialog", () => page.locator("section > button.remove").click());
          }

          await openSettings(page);
          for (const viewport of [{ width: 700, height: 535 }, { width: 970, height: 714 }]) {
            await page.setViewportSize(viewport);
            const label = `${viewport.width}x${viewport.height}, scale ${scale}, ${mode}`;
            await setTitle(page, "Настройки Telegram API");
            await waitForSettledDialog(page);
            const single = await measureHeader(page);
            assert.equal(single.devicePixelRatio, scale, `${label}: device scale must be emulated`);
            assertSingleLine(single, label);
            assert.match(single.headingFont, /Manrope Variable/u);
            await setTitle(page, longTitle);
            const long = await measureHeader(page);
            assertLongTitle(long, label);
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
    await server?.shutdown();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
