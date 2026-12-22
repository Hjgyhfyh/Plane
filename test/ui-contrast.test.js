import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";
import { contrastRatio, decodePng, measureButton, parseRgb } from "./ui-contrast-helpers.js";

const root = resolve(import.meta.dirname, "..");
const disableTransitions = "*, *::before, *::after { transition: none !important; animation: none !important; }";

let server;
let browser;
let port;

before(async () => {
  server = await createServer({
    root,
    logLevel: "error",
    server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false },
  });
  await server.listen();
  port = server.httpServer.address().port;
  for (const options of [{}, { channel: "msedge" }, { channel: "chrome" }]) {
    try {
      browser = await chromium.launch(options);
      break;
    } catch {
      // Try the next installed browser; CI images have Edge even without Playwright browsers.
    }
  }
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function openHarness(page, scenario, theme = "") {
  const query = `case=${scenario}${theme ? `&theme=${theme}` : ""}`;
  await page.goto(`http://127.0.0.1:${port}/test/ui-harness.html?${query}`);
  await page.addStyleTag({ content: disableTransitions });
}

function assertReadable(label, measurement) {
  assert.ok(
    measurement.contrast >= 4.5,
    `${label}: contrast ${measurement.contrast.toFixed(2)} < 4.5 (text ${measurement.color}, opacity ${measurement.opacity}, background ${measurement.backgroundColor} ${measurement.backgroundImage})`,
  );
}

function sameAppearance(a, b) {
  return a.color === b.color && a.opacity === b.opacity &&
    a.backgroundColor === b.backgroundColor && a.backgroundImage === b.backgroundImage &&
    a.borderColor === b.borderColor && a.boxShadow === b.boxShadow;
}

async function requestCount(page) {
  return await page.evaluate(() =>
    window.__uiTest.requests.filter((item) => item.method === "POST" || item.url === "release:check").length);
}

async function pendingCount(page, scenario) {
  if (scenario === "release") {
    return await page.evaluate(() => (window.__uiTest.release.pending() ? 1 : 0));
  }
  return await page.evaluate(() => window.__uiTest.pendingCount());
}

const scenarios = [
  {
    id: "import",
    prepare: async (page) => {
      await page.locator('input[aria-label="Выбрать файлы"]').setInputFiles({
        name: "synthetic.session",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("synthetic telethon session"),
      });
      await page.locator(".primary").waitFor({ state: "visible" });
      await page.locator(".primary:not([disabled])").waitFor();
    },
    errorResponse: (page) => page.evaluate(() => window.__uiTest.respond({ status: 500, body: { error: "Синтетическая ошибка импорта" } })),
    successResponse: (page) => page.evaluate(() => window.__uiTest.respond({
      status: 200,
      body: { profiles: [{ id: "201", name: "Синтетический профиль", sessionHealth: { state: "active" } }], skipped: 0 },
    })),
    retrySuccessResponse: (page) => page.evaluate(() => window.__uiTest.respond({
      status: 200,
      body: { profiles: [{ id: "201", name: "Синтетический профиль", sessionHealth: { state: "active" } }], skipped: 0 },
    })),
    errorText: "Синтетическая ошибка импорта",
    idleText: "Добавить аккаунты",
    busyText: "Добавляем аккаунты…",
    spinner: true,
  },
  {
    id: "release",
    prepare: async (page) => {
      await page.locator(".release-trigger").click();
      await page.locator(".release-dialog[open] .primary:not([disabled])").waitFor();
    },
    errorResponse: (page) => page.evaluate(() => window.__uiTest.release.reject()),
    successResponse: (page) => page.evaluate(() => window.__uiTest.release.resolve({
      currentVersion: "1.2.3", availableVersion: "1.3.0", lastCheckedAt: 1_700_000_000_000, releases: [],
    })),
    retrySuccessResponse: (page) => page.evaluate(() => window.__uiTest.release.resolve({
      currentVersion: "1.2.3", availableVersion: "1.3.0", lastCheckedAt: 1_700_000_000_000, releases: [],
    })),
    errorText: "Не удалось связаться",
    idleText: "Проверить обновления",
    busyText: "Проверяем обновления…",
    spinner: false,
  },
  {
    id: "api",
    prepare: async (page) => {
      await page.locator('input[name="apiId"]').fill("12345");
      await page.locator('input[name="apiHash"]').fill("0123456789abcdef0123456789abcdef");
      await page.locator(".primary:not([disabled])").waitFor();
    },
    errorResponse: (page) => page.evaluate(() => window.__uiTest.respond({ status: 500, body: { error: "Неверный API Hash" } })),
    successResponse: (page) => page.evaluate(() => window.__uiTest.respond({ status: 200, body: {} })),
    retrySuccessResponse: (page) => page.evaluate(() => window.__uiTest.respond({ status: 200, body: {} })),
    errorText: "Неверный API Hash",
    idleText: "Сохранить настройки",
    busyText: "Сохранение…",
    spinner: false,
  },
  {
    id: "add",
    prepare: async (page) => {
      await page.locator('input[type="tel"]').fill("+7 999 123-45-67");
      await page.locator(".primary:not([disabled])").waitFor();
    },
    errorResponse: (page) => page.evaluate(() => window.__uiTest.respond({ status: 500, body: { error: "Синтетическая ошибка входа" } })),
    successResponse: (page) => page.evaluate(() => window.__uiTest.respond({
      status: 200, body: { id: "flow-1", stage: "code", delivery: "app" },
    })),
    retrySuccessResponse: (page) => page.evaluate(() => window.__uiTest.respond({
      status: 200, body: { id: "flow-1", stage: "code", delivery: "app" },
    })),
    errorText: "Синтетическая ошибка входа",
    idleText: "Получить код",
    busyText: "Подождите…",
    spinner: false,
    afterSuccess: async (page) => {
      await page.locator('input[inputmode="numeric"]').fill("12345");
    },
  },
];

for (const scenario of scenarios) {
  test(`#27 ${scenario.id}: primary keeps contrast under the cursor while busy and recovers after error`, { timeout: 60_000 }, async (t) => {
    if (!browser) return t.skip("Playwright Chromium/Edge is not installed");
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    try {
      await openHarness(page, scenario.id);
      await scenario.prepare(page);
      const primary = page.locator(".primary").first();
      await primary.waitFor({ state: "visible" });

      const rest = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} rest`, rest);
      assert.equal(rest.disabled, false);

      await primary.hover();
      const hover = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} hover`, hover);
      assert.notEqual(hover.backgroundImage, rest.backgroundImage, `${scenario.id}: hover must have its own state background`);

      const box = await primary.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const active = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} active`, active);
      assert.notEqual(active.backgroundImage, rest.backgroundImage, `${scenario.id}: active must have its own state background`);
      await page.mouse.up();

      await primary.waitFor({ state: "visible" });
      await page.waitForFunction(() => /** @type {HTMLButtonElement | null} */ (document.querySelector(".primary"))?.disabled === true);
      assert.equal(await pendingCount(page, scenario.id), 1, `${scenario.id}: exactly one request is pending`);
      assert.equal(await requestCount(page), 1, `${scenario.id}: submit must not duplicate`);

      const busy = await primary.evaluate((element) => ({
        text: element.textContent.trim(),
        busy: element.getAttribute("aria-busy") === "true" || Boolean(element.closest('[aria-busy="true"]')),
        spinner: Boolean(element.querySelector(".import-spinner")),
        disabled: /** @type {HTMLButtonElement} */ (element).disabled,
      }));
      assert.equal(busy.disabled, true);
      assert.equal(busy.text, scenario.busyText);
      assert.equal(busy.text, scenario.id === "add" ? "Подождите…" : busy.text);
      assert.notEqual(busy.text, scenario.idleText, `${scenario.id}: waiting text must differ from idle text`);
      assert.ok(busy.text.includes("…"), `${scenario.id}: waiting label must visibly indicate progress`);
      assert.ok(busy.busy || busy.spinner, `${scenario.id}: waiting must be exposed without relying on color`);
      if (scenario.spinner) assert.equal(busy.spinner, true);
      assert.equal(await measureButton(page, ".primary").then((m) => m.cursor), "default");

      const pendingHover = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} busy under cursor`, pendingHover);
      assert.equal(pendingHover.opacity, 1, `${scenario.id}: disabled button must not fade the label`);
      assert.notEqual(pendingHover.backgroundImage, hover.backgroundImage, `${scenario.id}: hover must not replace the disabled background`);
      assert.notEqual(pendingHover.backgroundImage, rest.backgroundImage, `${scenario.id}: disabled must differ from rest`);
      assert.equal(pendingHover.color, rest.color, `${scenario.id}: disabled label keeps the primary text color`);

      // A disabled button and Enter must not send a second request.
      await page.evaluate(() => /** @type {HTMLButtonElement} */ (document.querySelector(".primary")).click());
      await page.keyboard.press("Enter");
      await page.waitForTimeout(50);
      assert.equal(await pendingCount(page, scenario.id), 1, `${scenario.id}: disabled button must not trigger again`);
      assert.equal(await requestCount(page), 1, `${scenario.id}: still exactly one request`);

      const focusedWhileBusy = await page.evaluate(() => document.activeElement === document.querySelector(".primary"));
      assert.equal(focusedWhileBusy, false, `${scenario.id}: disabled primary must not keep keyboard focus`);

      await scenario.errorResponse(page);
      await page.locator(".primary:not([disabled])").waitFor();
      assert.equal(await pendingCount(page, scenario.id), 0);
      const alert = page.locator('[role="alert"]');
      await alert.waitFor({ state: "visible" });
      assert.match(await alert.textContent(), new RegExp(scenario.errorText));

      // The cursor is still over the button after the error; it is enabled again.
      const recoveredUnderCursor = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} after error under cursor`, recoveredUnderCursor);
      assert.equal(recoveredUnderCursor.opacity, 1);
      assert.notEqual(recoveredUnderCursor.backgroundImage, pendingHover.backgroundImage);

      // Leaving and re-entering the button restores the normal hover state.
      await page.mouse.move(5, 5);
      await primary.hover();
      const recoveredHover = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} rehover after error`, recoveredHover);
      assert.equal(recoveredHover.backgroundImage, hover.backgroundImage, `${scenario.id}: hover state returns after error`);

      // Retry with Enter.
      await primary.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => /** @type {HTMLButtonElement | null} */ (document.querySelector(".primary"))?.disabled === true);
      await page.waitForFunction(() => window.__uiTest.pendingCount() === 1 || window.__uiTest.release.pending());
      assert.equal(await requestCount(page), 2, `${scenario.id}: retry sends the second request`);
      await scenario.retrySuccessResponse(page);
      await page.locator(".primary:not([disabled])").waitFor();
      await alert.waitFor({ state: "detached" }).catch(() => {});
      assert.equal(await alert.count(), 0, `${scenario.id}: error disappears after success`);

      await page.mouse.move(5, 5);
      const recovered = await measureButton(page, ".primary");
      assertReadable(`${scenario.id} after success`, recovered);
      assert.equal(recovered.disabled, false);
      assert.notEqual(recovered.backgroundImage, pendingHover.backgroundImage);

      // A repeated Enter after completion starts exactly one more operation.
      await scenario.afterSuccess?.(page);
      await primary.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => /** @type {HTMLButtonElement | null} */ (document.querySelector(".primary"))?.disabled === true);
      assert.equal(await requestCount(page), 3, `${scenario.id}: repeated action after completion is allowed once`);
      if (scenario.id === "release") await scenario.successResponse(page);
      else await scenario.successResponse(page);
      await page.locator(".primary:not([disabled])").waitFor();
    } finally {
      await page.close();
    }
  });
}

async function measureFocusRing(page, selector) {
  const locator = page.locator(selector);
  await locator.scrollIntoViewIfNeeded();
  const info = await locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focusVisible: element.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      outlineColor: style.outlineColor,
    };
  });
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  const shot = decodePng(await page.screenshot());
  const width = parseFloat(info.outlineWidth);
  const offset = parseFloat(info.outlineOffset);
  // The ring sits on the border edge shifted by outline-offset; the surface
  // next to it is outside for a positive offset and inside for a negative one.
  const ringX = Math.round(box.x - offset - width / 2);
  const surfaceX = offset >= 0
    ? Math.round(box.x - offset - width - 3)
    : Math.round(box.x - offset + width + 3);
  const y = Math.round(box.y + box.height / 2);
  const pixelAtPoint = (rawX) => {
    const x = Math.max(0, Math.min(shot.width - 1, rawX));
    const clampedY = Math.max(0, Math.min(shot.height - 1, y));
    const index = (clampedY * shot.width + x) * shot.channels;
    return { r: shot.pixels[index], g: shot.pixels[index + 1], b: shot.pixels[index + 2] };
  };
  const ringPixel = pixelAtPoint(ringX);
  const surfacePixel = pixelAtPoint(surfaceX);
  const outline = parseRgb(info.outlineColor);
  return {
    ...info,
    ratio: contrastRatio(outline, surfacePixel),
    ringRatio: contrastRatio(ringPixel, surfacePixel),
    ringPixel,
    surfacePixel,
    box,
    viewport,
  };
}

async function focusByTab(page, selector) {
  await page.mouse.click(2, 2);
  for (let attempt = 0; attempt < 40; attempt++) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, selector);
    if (focused) return true;
  }
  return false;
}

for (const theme of ["", "neutral"]) {
  test(`#27 button families stay readable in ${theme || "default"} theme`, { timeout: 90_000 }, async (t) => {
    if (!browser) return t.skip("Playwright Chromium/Edge is not installed");
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    try {
      await openHarness(page, "buttons", theme);
      await page.locator('[data-test="primary"]').waitFor();

      const enabled = [
        ["primary", "primary"], ["add", "add"], ["secondary", "secondary"],
        ["dialog-secondary", "dialog-secondary"], ["danger", "danger"],
        ["seg-on-idle", "seg-on-idle"], ["seg-on-select", "seg-on-select"],
      ];
      for (const [name] of enabled) {
        const selector = `[data-test="${name}"]`;
        await page.mouse.move(2, 2);
        const rest = await measureButton(page, selector);
        assertReadable(`${theme || "default"} ${name} rest`, rest);

        await page.locator(selector).hover();
        const hover = await measureButton(page, selector);
        assertReadable(`${theme || "default"} ${name} hover`, hover);
        if (["primary", "add", "secondary"].includes(name)) {
          assert.notEqual(hover.backgroundImage, rest.backgroundImage, `${name}: hover background is applied`);
        }
        if (["dialog-secondary", "danger"].includes(name)) {
          assert.notEqual(hover.borderColor, rest.borderColor, `${name}: hover border is applied`);
        }
        if (name === "seg-on-idle") assert.equal(hover.color, "rgb(255, 255, 255)");

        const box = await page.locator(selector).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        const active = await measureButton(page, selector);
        assertReadable(`${theme || "default"} ${name} active`, active);
        await page.mouse.up();
        await page.mouse.move(2, 2);
      }

      const disabled = [
        ["primary-disabled", "primary"], ["add-disabled", "add"], ["secondary-disabled", "secondary"],
        ["dialog-secondary-disabled", "dialog-secondary"], ["danger-disabled", "danger"],
        ["seg-off-select", "segmented selected"], ["seg-off-idle", "segmented idle"], ["purge", "purge"],
      ];
      for (const [name] of disabled) {
        const selector = `[data-test="${name}"]`;
        await page.mouse.move(2, 2);
        const rest = await measureButton(page, selector);
        assertReadable(`${theme || "default"} ${name} disabled`, rest);
        assert.equal(rest.opacity, 1, `${name}: disabled must not use opacity`);

        await page.locator(selector).hover();
        const hover = await measureButton(page, selector);
        assertReadable(`${theme || "default"} ${name} disabled hover`, hover);
        assert.ok(sameAppearance(rest, hover), `${name}: hover must not restyle a disabled button`);

        const box = await page.locator(selector).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        const active = await measureButton(page, selector);
        assertReadable(`${theme || "default"} ${name} disabled active`, active);
        assert.ok(sameAppearance(rest, active), `${name}: active must not restyle a disabled button`);
        await page.mouse.up();
        await page.mouse.move(2, 2);
      }

      for (const selector of ['[data-test="primary"]', '[data-test="add"]', '[data-test="secondary"]', '[data-test="danger"]', '[data-test="seg-on-idle"]']) {
        await openHarness(page, "buttons", theme);
        await page.locator('[data-test="primary"]').waitFor();
        assert.equal(await focusByTab(page, selector), true, `${selector}: must be reachable with Tab`);
        const ring = await measureFocusRing(page, selector);
        assert.equal(ring.focusVisible, true, `${selector}: focus-visible must match`);
        assert.equal(ring.outlineStyle, "solid");
        assert.ok(parseFloat(ring.outlineWidth) >= 2, `${selector}: focus ring width`);
        assert.ok(ring.ringRatio >= 3, `${selector}: rendered focus ring contrast ${ring.ringRatio.toFixed(2)} < 3 (${JSON.stringify(ring.ringPixel)} on ${JSON.stringify(ring.surfacePixel)})`);
        assert.ok(ring.ratio >= 3, `${selector}: focus ring color contrast ${ring.ratio.toFixed(2)} < 3 (${ring.outlineColor} on ${JSON.stringify(ring.surfacePixel)})`);
      }

      if (theme === "neutral") {
        const primary = await measureButton(page, '[data-test="primary"]');
        assert.match(primary.backgroundImage, /rgb\(250, 250, 250\)/, "neutral theme tokens must override the button palette");
      }
    } finally {
      await page.close();
    }
  });
}

test("#27 neutral theme overrides the button palette tokens", { timeout: 30_000 }, async (t) => {
  if (!browser) return t.skip("Playwright Chromium/Edge is not installed");
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  try {
    await openHarness(page, "buttons");
    const defaultPrimary = await measureButton(page, '[data-test="primary"]');
    await openHarness(page, "buttons", "neutral");
    const neutralPrimary = await measureButton(page, '[data-test="primary"]');
    assert.notEqual(defaultPrimary.backgroundImage, neutralPrimary.backgroundImage);
    assertReadable("neutral primary", neutralPrimary);
  } finally {
    await page.close();
  }
});
