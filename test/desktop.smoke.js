import assert from "node:assert/strict";
import { access, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { _electron as electron } from "playwright";
import { openBackups } from "../backups.js";
import { fixtureCredentials, temporaryDirectory } from "./fixtures.js";

test("packaged Windows application opens an isolated catalogue at 125% and 150%", {
  skip: process.platform !== "win32",
  timeout: 90_000,
}, async (t) => {
  assert.ok((await readdir("release")).some((file) => /^Plane-Setup-.*-x64\.exe$/i.test(file)));
  const executablePath = resolve("release/win-unpacked/Plane.exe");
  await access(executablePath);
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  try {
    backups.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    for (const [id, name] of [["101", "Первый тестовый"], ["102", "Второй тестовый"]]) {
      backups.save({
        id, name, premium: false, sessionHealth: { state: "inactive", reason: "Синтетическая запись" },
      }, "synthetic-session-" + id);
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
      assert.match(page.url(), /^http:\/\/127\.0\.0\.1:/);
      const second = page.getByRole("button", { name: /Второй тестовый/ }).first();
      await second.focus();
      await second.press("End");
      await page.getByRole("heading", { name: "Первый тестовый" }).waitFor();
      await page.getByRole("button", { name: /Первый тестовый/ }).first().press("Home");
      await page.getByRole("heading", { name: "Второй тестовый" }).waitFor();
      assert.equal(await page.evaluate(() => window.devicePixelRatio), scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await access(join(directory, "desktop"));
    } finally {
      await app.close();
    }
  }
});
