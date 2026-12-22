import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, net, powerMonitor, safeStorage, session, shell } from "electron";
import { planeDataDirectory } from "../plane-paths.js";
import { readTheme, validTheme, windowBackgroundColor, writeTheme } from "../theme-settings.js";
import { vaultPaths } from "../vault-paths.js";
import { createReleaseChecker, releasesPage } from "./releases.mjs";
import { createHelloVaultKey, unlockVaultKey, unlockVaultKeyHello, vaultKeyStatus } from "./vault-key.mjs";
import { windowsHelloProvider } from "./windows-hello.mjs";

const data = planeDataDirectory(true);
const paths = vaultPaths(data);
const desktopData = join(data, "desktop");
mkdirSync(desktopData, { recursive: true, mode: 0o700 });
let currentTheme = readTheme(data);
app.setPath("userData", desktopData);
app.setAppUserModelId("com.hjgyhfyh.plane");
app.setName("Plane");

let window;
let service;
let stopping = Promise.resolve();
let origin;
let token;
let generation = 0;
let unlocking = false;
let lastActivity = Date.now();
let quitting = false;
const icon = fileURLToPath(new URL("./icon.ico", import.meta.url));
const preload = fileURLToPath(new URL("./preload.cjs", import.meta.url));
const lockedPage = new URL("./locked.html", import.meta.url).href;
const releaseChecker = createReleaseChecker({
  currentVersion: app.getVersion(), cacheFile: join(desktopData, "releases.json"),
  fetcher: (url, options) => net.fetch(url, options),
});

function isAppPage(url) {
  return typeof url === "string" && Boolean(origin) && (url === origin || url.startsWith(origin + "/"));
}

function trustedFrame(event, page) {
  const contents = window?.webContents;
  return Boolean(contents && event.sender === contents && event.senderFrame &&
    event.senderFrame === contents.mainFrame && page(event.senderFrame.url));
}

function startService(desktopToken, key, recover) {
  const env = { ...process.env };
  for (const name of ["NODE_OPTIONS", "NODE_PATH", "PLANE_ENV_FILE", "TELEGRAM_API_ID", "TELEGRAM_API_HASH", "PLANE_TELEGRAM_PROXY"]) {
    delete env[name];
  }
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL("./service.mjs", import.meta.url)), [], {
      execPath: join(process.resourcesPath, "runtime", "node.exe"),
      execArgv: [],
      cwd: app.getAppPath(),
      env,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    service = child;
    const finish = (error, port) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(port);
    };
    const timer = setTimeout(() => finish(new Error("Локальная служба Plane не ответила.")), 120_000);
    child.once("error", (error) => finish(error));
    child.once("exit", () => {
      finish(new Error("Локальная служба Plane остановилась."));
      if (service !== child) return;
      service = null;
      if (origin && !quitting) void lockVault().catch(() => {});
    });
    let sent = false;
    child.on("message", (raw) => {
      const result = /** @type {any} */ (raw);
      if (result?.ready === true && !sent) {
        sent = true;
        const keyBytes = [...key];
        child.send({ token: desktopToken, keyBytes, recover }, (error) => {
          keyBytes.fill(0);
          key.fill(0);
          if (error) finish(error);
        });
      } else if (Number.isInteger(result?.port) && result.port > 0) finish(null, result.port);
      else finish(new Error(result?.error || "Не удалось открыть хранилище Plane."));
    });
  });
}

function stopService() {
  const child = service;
  if (!child) return stopping;
  service = null;
  stopping = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => child.kill(), 8_000);
    const exited = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once("exit", exited);
    child.once("error", exited);
    if (child.connected) child.disconnect();
  });
  return stopping;
}

async function lockVault(navigate = true) {
  generation++;
  origin = null;
  token = null;
  const closed = stopService();
  if (navigate && window && !window.isDestroyed()) {
    await window.loadURL(lockedPage).catch(() => {});
    if (!window.isDestroyed() && window.webContents.getURL() === lockedPage && process.platform === "win32") {
      window.setContentProtection(false);
    }
  }
  await closed;
}

async function unlock(event, password, recover = false) {
  if (!trustedFrame(event, (url) => url === lockedPage) || unlocking) {
    return { error: "Разблокировка уже выполняется или окно недоступно." };
  }
  unlocking = true;
  const attempt = generation;
  let key;
  try {
    await stopping;
    if (recover) {
      if (!existsSync(paths.recovery)) throw new Error("Копия миграции не найдена.");
      const confirm = await dialog.showMessageBox(window, {
        type: "warning", title: "Восстановление Plane",
        message: "Восстановить состояние хранилища на момент миграции?",
        detail: "Текущая зашифрованная база будет сохранена отдельным файлом.",
        buttons: ["Отмена", "Восстановить"], cancelId: 0, defaultId: 0,
      });
      if (confirm.response !== 1) return {};
    }
    if (attempt !== generation) return {};
    key = await unlockVaultKey({ directory: data, password, safeStorage, allowCreate: !recover });
    if (attempt !== generation) return {};
    const desktopToken = randomUUID();
    const port = await startService(desktopToken, key, recover);
    if (attempt !== generation) return {};
    token = desktopToken;
    origin = `http://127.0.0.1:${port}`;
    lastActivity = Date.now();
    await window.loadURL(origin);
    return { ok: true };
  } catch (error) {
    const restoreScreen = Boolean(origin);
    origin = null;
    token = null;
    await stopService();
    if (restoreScreen && window && !window.isDestroyed()) await window.loadURL(lockedPage).catch(() => {});
    return { error: error.message || "Не удалось открыть хранилище Plane." };
  } finally {
    key?.fill(0);
    unlocking = false;
  }
}

async function unlockHello(event) {
  if (!trustedFrame(event, (url) => url === lockedPage) || unlocking) {
    return { error: "Разблокировка уже выполняется или окно недоступно." };
  }
  unlocking = true;
  const attempt = generation;
  let key;
  try {
    await stopping;
    if (attempt !== generation) return {};
    if (existsSync(paths.key)) {
      key = await unlockVaultKeyHello({ directory: data, safeStorage, helloProvider: windowsHelloProvider });
    } else {
      key = await createHelloVaultKey({ directory: data, safeStorage, helloProvider: windowsHelloProvider, allowCreate: true });
    }
    if (attempt !== generation) return {};
    const desktopToken = randomUUID();
    const port = await startService(desktopToken, key, false);
    if (attempt !== generation) return {};
    token = desktopToken;
    origin = `http://127.0.0.1:${port}`;
    lastActivity = Date.now();
    await window.loadURL(origin);
    return { ok: true };
  } catch (error) {
    const restoreScreen = Boolean(origin);
    origin = null;
    token = null;
    await stopService();
    if (restoreScreen && window && !window.isDestroyed()) await window.loadURL(lockedPage).catch(() => {});
    return { error: error.message || "Не удалось открыть хранилище Plane." };
  } finally {
    key?.fill(0);
    unlocking = false;
  }
}

async function openWindow() {
  const browserSession = session.fromPartition("plane");
  browserSession.webRequest.onBeforeSendHeaders((details, done) => {
    const requestHeaders = token && isAppPage(details.url)
      ? { ...details.requestHeaders, "X-Plane-Desktop": token }
      : details.requestHeaders;
    done({ requestHeaders });
  });
  const canWriteClipboard = (contents, permission, url) =>
    contents === window?.webContents && permission === "clipboard-sanitized-write" && isAppPage(url);
  browserSession.setPermissionCheckHandler(canWriteClipboard);
  browserSession.setPermissionRequestHandler((contents, permission, done, details) => {
    done(canWriteClipboard(contents, permission, details.requestingUrl));
  });

  window = new BrowserWindow({
    width: 970,
    height: 714,
    minWidth: 700,
    minHeight: 535,
    title: "Plane",
    icon,
    frame: false,
    roundedCorners: true,
    backgroundColor: windowBackgroundColor(currentTheme),
    show: false,
    webPreferences: {
      session: browserSession,
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const contents = window.webContents;
  const notifyState = () => contents.send("plane:maximized", window.isMaximized());
  window.on("maximize", notifyState);
  window.on("unmaximize", notifyState);
  window.once("ready-to-show", () => window.show());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  for (const eventName of ["will-navigate", "will-redirect"]) {
    contents.on(eventName, (event, url) => { if (!isAppPage(url) && url !== lockedPage) event.preventDefault(); });
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppPage(contents.getURL()) && url === "https://my.telegram.org/apps") void shell.openExternal(url);
    return { action: "deny" };
  });
  const lock = () => { void lockVault().catch(() => {}); };
  powerMonitor.on("lock-screen", lock);
  powerMonitor.on("suspend", lock);
  setInterval(() => {
    if (origin && Date.now() - lastActivity >= 300_000) lock();
  }, 5_000).unref();
  await window.loadURL(lockedPage);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  ipcMain.on("plane:window", (event, action) => {
    if (!trustedFrame(event, (url) => isAppPage(url) || url === lockedPage)) return;
    if (action === "minimize") window.minimize();
    if (action === "maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    }
    if (action === "close") window.close();
  });
  ipcMain.on("plane:activity", (event) => {
    if (trustedFrame(event, isAppPage)) lastActivity = Date.now();
  });
  ipcMain.on("plane:lock", (event) => {
    if (trustedFrame(event, isAppPage)) void lockVault().catch(() => {});
  });
  ipcMain.handle("plane:release-status", (event) => trustedFrame(event, isAppPage) ? releaseChecker.status() : null);
  ipcMain.on("plane:theme-get", (event) => {
    event.returnValue = trustedFrame(event, (url) => url === lockedPage || isAppPage(url))
      ? currentTheme : "mono";
  });
  ipcMain.handle("plane:theme-set", (event, theme) => {
    if (!trustedFrame(event, isAppPage) || !validTheme(theme)) return { ok: false, theme: currentTheme };
    try {
      writeTheme(data, theme);
    } catch {
      return { ok: false, theme: currentTheme };
    }
    currentTheme = theme;
    if (window && !window.isDestroyed()) window.setBackgroundColor(windowBackgroundColor(theme));
    return { ok: true, theme };
  });
  ipcMain.handle("plane:check-releases", (event) => trustedFrame(event, isAppPage) ? releaseChecker.check() : null);
  ipcMain.handle("plane:open-releases", async (event) => {
    if (!trustedFrame(event, isAppPage)) return false;
    return shell.openExternal(releasesPage).then(() => true, () => false);
  });
  ipcMain.handle("plane:protect-login-codes", (event, protect) => {
    if (!trustedFrame(event, isAppPage) || typeof protect !== "boolean" || process.platform !== "win32") return false;
    window.setContentProtection(protect);
    return window.isContentProtected() === protect;
  });
  ipcMain.handle("plane:vault-state", (event) => {
    if (!trustedFrame(event, (url) => url === lockedPage)) return null;
    const status = vaultKeyStatus(data);
    return {
      configured: status.configured,
      mode: status.mode,
      fresh: status.fresh,
      canRecover: status.mode === "password" && status.configured && existsSync(paths.recovery),
      legacySettings: existsSync(join(data, ".env")),
    };
  });
  ipcMain.handle("plane:hello-availability", async (event) => {
    if (!trustedFrame(event, (url) => url === lockedPage)) return { available: false, code: "UNAVAILABLE" };
    if (unlocking) return { available: false, code: "BUSY" };
    if (!vaultKeyStatus(data).fresh) return { available: false, code: "NOT_FRESH" };
    try {
      const result = await windowsHelloProvider.availability();
      return result?.available === true ? { available: true } : { available: false, code: result?.code || "UNAVAILABLE" };
    } catch {
      return { available: false, code: "UNAVAILABLE" };
    }
  });
  ipcMain.handle("plane:unlock", (event, password) => unlock(event, password));
  ipcMain.handle("plane:unlock-hello", (event) => unlockHello(event));
  ipcMain.handle("plane:recover", (event, password) => unlock(event, password, true));
  app.whenReady().then(openWindow).catch((error) => {
    void stopService();
    dialog.showErrorBox("Plane", "Не удалось открыть приложение.\n\n" + error.message);
    app.exit(1);
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void lockVault(false).finally(() => app.quit());
  });
}
