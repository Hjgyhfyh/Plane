import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const harnessUrl = "/test/fixtures/backup-import-harness.html";
let server;
let browser;
let baseUrl;

before(async () => {
  server = await createServer({
    configFile: false,
    root,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, ws: false },
  });
  await server.listen();
  const address = server.httpServer.address();
  assert.equal(typeof address, "object");
  baseUrl = `http://127.0.0.1:${address.port}${harnessUrl}`;
  let launchError;
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
      break;
    } catch (error) {
      launchError = error;
    }
  }
  if (!browser) throw launchError;
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function openHarness() {
  const page = await browser.newPage();
  const requests = [];
  let held = null;
  await page.addInitScript(() => {
    window.__fileInputClicks = 0;
    const original = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function patchedClick() {
      if (this.type === "file") window.__fileInputClicks++;
      return original.call(this);
    };
  });
  await page.route("**/api/import/backups", async (route) => {
    const request = route.request();
    requests.push({
      method: request.method(),
      body: request.postDataBuffer()?.toString("latin1") ?? "",
    });
    const pending = held;
    if (pending) {
      pending.started();
      await pending.promise;
    }
    await route.fulfill({
      json: { profiles: [{ id: "901", name: "Synthetic", premium: false }], skipped: 0 },
    }).catch(() => {});
  });
  const choosers = [];
  page.on("filechooser", (chooser) => choosers.push(chooser));
  await page.goto(baseUrl);
  await page.locator(".backup-drop-area").waitFor();
  function holdImport() {
    let release;
    let started;
    const startedPromise = new Promise((resolveStarted) => { started = resolveStarted; });
    const promise = new Promise((resolveRelease) => { release = resolveRelease; });
    held = { promise, started };
    return {
      started: startedPromise,
      release: () => {
        held = null;
        release();
      },
    };
  }
  return { page, requests, choosers, holdImport };
}

async function pickVia(page, trigger, files) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), trigger()]);
  await chooser.setFiles(files);
  return chooser;
}

const filePayload = (name, text = "synthetic fixture") => ({
  name,
  mimeType: "application/octet-stream",
  buffer: Buffer.from(text),
});

async function selectedCount(page) {
  return page.locator(".backup-selection span").textContent();
}

test("the import zone is a keyboard-accessible button that opens exactly one shared file chooser", {
  timeout: 45_000,
}, async () => {
  const { page, requests, choosers } = await openHarness();
  try {
    const zone = page.locator(".backup-drop-area");
    const accessible = page.getByRole("button", { name: "Выберите файлы .session или ZIP" });
    await accessible.waitFor();
    assert.equal(await zone.evaluate((element) => element.tagName), "BUTTON");
    assert.equal(await zone.getAttribute("type"), "button");
    assert.equal(await page.locator(".backup-drop-title").textContent(), "Выберите файлы .session или ZIP");
    assert.equal(await page.locator(".backup-drop-hint").textContent(), "Перетащите .session, ZIP или папки tdata");
    const folderInput = page.getByLabel("Выбрать папку");
    assert.equal(await folderInput.getAttribute("webkitdirectory"), "");
    const fileInput = page.getByLabel("Выбрать файлы");
    assert.equal(await fileInput.getAttribute("accept"), ".session,.zip");
    assert.equal(await fileInput.getAttribute("multiple"), "");

    await page.keyboard.press("Tab");
    assert.equal(await zone.evaluate((element) => document.activeElement === element), true);
    const focus = await zone.evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
    });
    assert.notEqual(focus.style, "none");
    assert.ok(focus.width >= 2);

    const box = await zone.boundingBox();
    assert.ok(box && box.width > 80 && box.height > 60);
    const points = [
      [box.width / 2, box.height / 2],
      [20, 20],
      [box.width - 20, 20],
      [20, box.height - 20],
      [box.width - 20, box.height - 20],
    ];
    for (const [index, [x, y]] of points.entries()) {
      const chooser = await pickVia(page, () => zone.click({ position: { x, y } }), [
        filePayload(`click-${index}.session`),
      ]);
      assert.equal(await chooser.element().evaluate((element) => element.getAttribute("aria-label")), "Выбрать файлы");
      assert.equal(chooser.isMultiple(), true);
    }
    assert.equal(choosers.length, 5);
    assert.equal(await page.evaluate(() => window.__fileInputClicks), 5);
    assert.equal(await selectedCount(page), "Выбрано 5 файлов");

    const enterChooserPromise = page.waitForEvent("filechooser");
    await zone.focus();
    await page.keyboard.press("Enter");
    const enterChooser = await enterChooserPromise;
    assert.equal(await enterChooser.element().evaluate((element) => element.getAttribute("aria-label")), "Выбрать файлы");
    await enterChooser.setFiles([filePayload("enter.session")]);
    assert.equal(choosers.length, 6);
    assert.equal(await page.evaluate(() => window.__fileInputClicks), 6);

    const spaceChooserPromise = page.waitForEvent("filechooser");
    await zone.focus();
    await page.keyboard.press("Space");
    const spaceChooser = await spaceChooserPromise;
    assert.equal(await spaceChooser.element().evaluate((element) => element.getAttribute("aria-label")), "Выбрать файлы");
    await spaceChooser.setFiles([filePayload("space.zip")]);
    assert.equal(choosers.length, 7);
    assert.equal(await page.evaluate(() => window.__fileInputClicks), 7);
    assert.equal(await selectedCount(page), "Выбрано 7 файлов");
    assert.equal(requests.length, 0);
  } finally {
    await page.close();
  }
});

test("zone selection keeps the preliminary list, filters formats, cancels safely and keeps folder import", {
  timeout: 45_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "plane-import-folder-"));
  const { page, requests } = await openHarness();
  try {
    const zone = page.locator(".backup-drop-area");
    await pickVia(page, () => zone.click(), [filePayload("alpha.session")]);
    assert.equal(await selectedCount(page), "Выбран 1 файл");
    await pickVia(page, () => zone.click(), [filePayload("alpha.session")]);
    assert.equal(await selectedCount(page), "Выбрано 2 файла");
    await pickVia(page, () => zone.click(), [
      filePayload("beta.session"),
      filePayload("archive.zip"),
      filePayload("notes.txt"),
    ]);
    assert.equal(await selectedCount(page), "Выбрано 4 файла");
    assert.equal(await page.getByRole("alert").count(), 0);
    await pickVia(page, () => zone.click(), [filePayload("notes.txt")]);
    assert.equal(await selectedCount(page), "Выбрано 4 файла");
    assert.equal(await page.getByRole("alert").textContent(), "В выбранных файлах нет .session, ZIP или tdata.");
    assert.equal(requests.length, 0);

    const passcode = page.getByLabel("Локальный пароль tdata, если задан");
    await passcode.fill("synthetic-passcode");
    await page.getByRole("button", { name: "Очистить" }).click();
    assert.equal(await page.locator(".backup-selection").count(), 0);
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(await passcode.inputValue(), "synthetic-passcode");
    assert.equal(await page.getByRole("button", { name: "Добавить аккаунты" }).isDisabled(), true);

    await pickVia(page, () => zone.click(), [filePayload("again.session")]);
    assert.equal(await selectedCount(page), "Выбран 1 файл");
    const chooserPromise = page.waitForEvent("filechooser");
    await zone.click();
    await chooserPromise;
    assert.equal(await selectedCount(page), "Выбран 1 файл");
    assert.equal(await passcode.inputValue(), "synthetic-passcode");
    assert.equal(requests.length, 0);
    await page.close();

    const folder = await openHarness();
    try {
      const folderPage = folder.page;
      const folderDir = join(directory, "tdata");
      await mkdir(folderDir, { recursive: true });
      await writeFile(join(folderDir, "key_datas"), Buffer.from("synthetic tdata fixture"));
      const [chooser] = await Promise.all([
        folderPage.waitForEvent("filechooser"),
        folderPage.locator(".backup-pickers label", { hasText: "Выбрать папку" }).click(),
      ]);
      assert.equal(await chooser.element().evaluate((element) => element.getAttribute("aria-label")), "Выбрать папку");
      assert.equal(chooser.isMultiple(), false);
      await chooser.setFiles(directory);
      assert.equal(await selectedCount(folderPage), "Выбран 1 файл");
      assert.equal(folder.requests.length, 0);
    } finally {
      await folder.page.close();
    }
  } finally {
    await page.close().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});

test("busy import blocks the zone, submits once and keeps drag-and-drop auto import", {
  timeout: 45_000,
}, async () => {
  const { page, requests, choosers, holdImport } = await openHarness();
  try {
    const zone = page.locator(".backup-drop-area");
    await pickVia(page, () => zone.click(), [filePayload("submit.session")]);
    await page.getByLabel("Локальный пароль tdata, если задан").fill("synthetic-passcode");
    assert.equal(requests.length, 0);

    const held = holdImport();
    await page.getByRole("button", { name: "Добавить аккаунты" }).click();
    await held.started;
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.match(requests[0].body, /submit\.session/);
    assert.match(requests[0].body, /synthetic-passcode/);
    assert.equal(await zone.isDisabled(), true);
    assert.equal(await zone.getAttribute("data-importing"), "true");
    assert.equal(await page.locator(".backup-drop-hint").textContent(), "Идёт импорт, дождитесь завершения");

    const chooserCount = choosers.length;
    const clickCount = await page.evaluate(() => window.__fileInputClicks);
    const box = await zone.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await zone.evaluate((element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector(".backup-drop-area")).focus());
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    assert.equal(await zone.evaluate((element) => document.activeElement === element), false);
    assert.equal(choosers.length, chooserCount);
    assert.equal(await page.evaluate(() => window.__fileInputClicks), clickCount);
    assert.equal(requests.length, 1);

    held.release();
    await page.waitForFunction(() => window.__harness.added.length === 1);
    assert.equal(await zone.isDisabled(), false);
    assert.equal(await page.locator(".backup-drop-hint").textContent(), "Перетащите .session, ZIP или папки tdata");

    await page.evaluate(() => window.__harness.setBusy(true));
    await page.waitForFunction(() => /** @type {HTMLButtonElement} */ (document.querySelector(".backup-drop-area")).disabled);
    const busyChooserCount = choosers.length;
    await zone.evaluate((element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    assert.equal(choosers.length, busyChooserCount);
    await page.evaluate(() => window.__harness.setBusy(false));
    await page.close();

    const dropped = await openHarness();
    try {
      const dropPage = dropped.page;
      await dropPage.evaluate(() => {
        const file = new File(["synthetic drag-and-drop"], "dropped.session", { type: "application/octet-stream" });
        window.__harness.setIncomingFiles([{ file, path: "dropped.session" }]);
      });
      await dropPage.waitForFunction(() => window.__harness.added.length === 1);
      assert.equal(dropped.requests.length, 1);
      assert.match(dropped.requests[0].body, /dropped\.session/);
      assert.equal(await dropPage.evaluate(() => window.__harness.dropHandled), 1);
      assert.equal(dropped.choosers.length, 0);
    } finally {
      await dropped.page.close();
    }
  } finally {
    await page.close().catch(() => {});
  }
});
