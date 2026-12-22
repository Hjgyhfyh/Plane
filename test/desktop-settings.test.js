import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  applyAutoStart, autoStartArg, defaultAppSettings, isAutoStartLaunch, loadAppSettings, normalizeAppSettings, saveAppSettings,
} from "../desktop/app-settings.mjs";
import { trayMenuTemplate } from "../desktop/tray.mjs";

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), "plane-settings-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("tray, autostart, notifications and code copying are off by default", async (t) => {
  const folder = await directory(t);
  const file = join(folder, "desktop", "settings.json");
  assert.deepEqual(defaultAppSettings, {
    trayEnabled: false, autoStart: false, loginNotifications: false, copyLoginCode: false,
  });
  assert.deepEqual(loadAppSettings(file), defaultAppSettings);
  assert.deepEqual(normalizeAppSettings(null), defaultAppSettings);
  assert.deepEqual(normalizeAppSettings([]), defaultAppSettings);
  assert.deepEqual(normalizeAppSettings({ trayEnabled: "true", autoStart: 1, loginNotifications: null, copyLoginCode: 0 }),
    defaultAppSettings);
});

test("desktop settings ignore corrupt or partial files and persist only booleans", async (t) => {
  const folder = await directory(t);
  const file = join(folder, "desktop", "settings.json");
  await mkdir(join(folder, "desktop"), { recursive: true });
  await writeFile(file, "{broken");
  assert.deepEqual(loadAppSettings(file), defaultAppSettings);
  await writeFile(file, JSON.stringify({
    trayEnabled: true, autoStart: "yes", loginNotifications: 1, copyLoginCode: true, unknown: true,
  }));
  assert.deepEqual(loadAppSettings(file), {
    trayEnabled: true, autoStart: false, loginNotifications: false, copyLoginCode: true,
  });
  await writeFile(file, "null");
  assert.deepEqual(loadAppSettings(file), defaultAppSettings);
  assert.deepEqual(saveAppSettings(file, {
    trayEnabled: true, autoStart: true, loginNotifications: true, copyLoginCode: false, extra: true,
  }), {
    trayEnabled: true, autoStart: true, loginNotifications: true, copyLoginCode: false,
  });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    trayEnabled: true, autoStart: true, loginNotifications: true, copyLoginCode: false,
  });
});

test("autostart only changes the Windows login item on explicit opt-in and passes the locked start flag", () => {
  assert.equal(isAutoStartLaunch(["--autostart"]), true);
  assert.equal(isAutoStartLaunch(["Plane.exe", "--autostart"]), true);
  assert.equal(isAutoStartLaunch(["--other"]), false);
  assert.equal(isAutoStartLaunch(undefined), false);
  const calls = [];
  const hooks = {
    platform: "win32",
    executablePath: "C:\\Program Files\\Plane\\Plane.exe",
    setLoginItemSettings: (options) => calls.push(options),
  };
  assert.equal(applyAutoStart(true, hooks), true);
  assert.deepEqual(calls.at(-1), {
    openAtLogin: true, path: hooks.executablePath, args: [autoStartArg], enabled: true,
  });
  assert.equal(applyAutoStart(false, hooks), true);
  assert.deepEqual(calls.at(-1), {
    openAtLogin: false, path: hooks.executablePath, args: [autoStartArg],
  });
  assert.equal(calls.length, 2);
  let nonWindowsCalled = false;
  assert.equal(applyAutoStart(true, {
    platform: "linux", executablePath: "/opt/Plane", setLoginItemSettings: () => { nonWindowsCalled = true; },
  }), false);
  assert.equal(nonWindowsCalled, false);
  assert.equal(applyAutoStart(true, {
    platform: "win32", executablePath: hooks.executablePath,
    setLoginItemSettings: () => { throw new Error("registry denied"); },
  }), false);
});

test("tray menu exposes the lock, open and quit commands", () => {
  const called = [];
  const menu = trayMenuTemplate({
    onOpen: () => called.push("open"),
    onLock: () => called.push("lock"),
    onQuit: () => called.push("quit"),
  });
  assert.deepEqual(menu.filter((item) => item.type !== "separator").map((item) => item.label), [
    "Открыть Plane", "Заблокировать", "Выйти",
  ]);
  assert.equal(menu.filter((item) => item.type === "separator").length, 1);
  for (const item of menu) item.click?.();
  assert.deepEqual(called, ["open", "lock", "quit"]);
  const localized = trayMenuTemplate({ labels: { open: "Open Plane", lock: "Lock vault", quit: "Quit" } });
  assert.deepEqual(localized.filter((item) => item.type !== "separator").map((item) => item.label),
    ["Open Plane", "Lock vault", "Quit"]);
});
