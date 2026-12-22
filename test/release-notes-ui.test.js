import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

async function launchBrowser() {
  for (const options of [{ channel: "msedge" }, { channel: "chrome" }, {}]) {
    try {
      return await chromium.launch({ ...options, headless: true });
    } catch {
      // Try the next installed browser.
    }
  }
  return null;
}

test("release dialog shows inert Markdown with accessible scrolling at 535 px", {
  timeout: 60_000,
}, async (t) => {
  const server = await createServer({
    root: process.cwd(),
    logLevel: "error",
    optimizeDeps: { entries: ["test/release-ui-harness.html"] },
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  t.after(() => server.close());
  const base = server.resolvedUrls?.local?.[0];
  assert.ok(base, "Vite dev server did not report a local URL");
  const browser = await launchBrowser();
  if (!browser) {
    t.skip("No Chromium-based browser is available for the release dialog UI check");
    return;
  }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 700, height: 535 } });
  const externalRequests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol !== "data:") {
      externalRequests.push(request.url());
    }
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${base}test/release-ui-harness.html`);
  await page.getByRole("button", { name: "Update available" }).click();
  const modal = page.getByRole("dialog", { name: "Plane updates" });
  await modal.getByRole("heading", { name: "Version history" }).waitFor();
  await modal.getByRole("heading", { name: "What changed" }).waitFor();

  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Close");
  assert.equal(await modal.locator("img, a, script, iframe, object, embed").count(), 0);
  assert.equal(await modal.getByRole("button", { name: "Open GitHub Releases" }).count(), 1);
  assert.equal(await modal.locator(".release-notes h4, .release-notes h5, .release-notes h6").first().textContent(), "What changed");
  assert.equal(await modal.locator(".release-notes strong").first().textContent(), "bold");
  assert.equal(await modal.locator(".release-notes em").first().textContent(), "italic");
  assert.equal(await modal.locator(".release-notes p code").first().textContent(), "inline **code** ##");
  const preCode = modal.locator(".release-notes pre code").first();
  assert.match(await preCode.textContent(), /^line 0: x{180} \*\*not bold\*\* ## not heading\n/);
  const notesText = await modal.locator(".release-notes").first().textContent();
  assert.match(notesText, /<img src="https:\/\/external\.invalid\/image\.png">/);
  assert.match(notesText, /\[Link\]\(https:\/\/external\.invalid\/\)/);
  assert.match(notesText, /<https:\/\/external\.invalid\/auto>/);
  assert.ok(await modal.locator(".release-notes ul > li").count() >= 30);
  assert.equal(await modal.locator(".release-notes ol > li").count(), 2);

  const metrics = await modal.evaluate((dialog) => {
    const style = getComputedStyle(dialog);
    const pre = dialog.querySelector(".release-notes pre");
    const preStyle = getComputedStyle(pre);
    return {
      scrollbarColor: style.scrollbarColor,
      scrollbarWidth: style.scrollbarWidth,
      overflowY: style.overflowY,
      clientHeight: dialog.clientHeight,
      scrollHeight: dialog.scrollHeight,
      clientWidth: dialog.clientWidth,
      scrollWidth: dialog.scrollWidth,
      preClientWidth: pre.clientWidth,
      preScrollWidth: pre.scrollWidth,
      preOverflowX: preStyle.overflowX,
      preTabIndex: /** @type {HTMLElement} */ (pre).tabIndex,
    };
  });
  assert.notEqual(metrics.scrollbarColor, "auto");
  assert.match(metrics.scrollbarColor, /rgba?\(/);
  assert.equal(metrics.scrollbarWidth, "thin");
  assert.equal(metrics.overflowY, "auto");
  assert.ok(metrics.clientHeight <= 535, JSON.stringify(metrics));
  assert.ok(metrics.scrollHeight > metrics.clientHeight + 100, JSON.stringify(metrics));
  assert.ok(metrics.scrollWidth <= metrics.clientWidth, JSON.stringify(metrics));
  assert.equal(metrics.preOverflowX, "auto");
  assert.equal(metrics.preTabIndex, 0);
  assert.ok(metrics.preScrollWidth > metrics.preClientWidth, JSON.stringify(metrics));

  const box = await modal.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 240);
  await page.waitForFunction(() => document.querySelector(".release-dialog").scrollTop > 0);
  await page.waitForTimeout(150);

  const pressKey = async (key) => {
    await page.keyboard.press(key);
    await page.waitForTimeout(400);
  };
  await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector(".release-dialog .remove")).focus());
  await pressKey("Home");
  assert.ok(await modal.evaluate((dialog) => dialog.scrollTop <= 1));
  await pressKey("PageDown");
  assert.ok(await modal.evaluate((dialog) => dialog.scrollTop > 0));
  await pressKey("End");
  assert.ok(await modal.evaluate((dialog) => dialog.scrollTop + 1 >= dialog.scrollHeight - dialog.clientHeight));
  await pressKey("Home");
  assert.ok(await modal.evaluate((dialog) => dialog.scrollTop <= 1));

  const pre = modal.locator(".release-notes pre").first();
  await pre.focus();
  await pressKey("ArrowRight");
  assert.ok(await pre.evaluate((element) => element.scrollLeft > 0));

  await modal.locator("summary").filter({ hasText: "1.9.0" }).click();
  await modal.getByText("No release notes are available.").waitFor();
  await modal.locator("summary").filter({ hasText: "1.8.0" }).click();
  const malformed = modal.locator("details").filter({ hasText: "1.8.0" }).locator(".release-notes");
  await malformed.waitFor();
  assert.match(await malformed.textContent(), /broken/);
  assert.match(await malformed.textContent(), /unclosed/);
  assert.equal(await malformed.locator("pre code").count(), 1);

  assert.deepEqual(externalRequests, []);
  assert.deepEqual(pageErrors, []);
});
