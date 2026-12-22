import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, powerMonitor, safeStorage, session, shell, Tray } from "electron";
import { validLanguage } from "../language.js";
import { planeDataDirectory } from "../plane-paths.js";
import { uiText } from "../ui-text.js";
import { vaultPaths } from "../vault-paths.js";
import { applyAutoStart, isAutoStartLaunch, loadAppSettings, saveAppSettings } from "./app-settings.mjs";
import { createLoginWatcher } from "./login-notify.mjs";
import { createReleaseChecker, releasesPage } from "./releases.mjs";
import { trayMenuTemplate } from "./tray.mjs";
import { unlockVaultKey } from "./vault-key.mjs";

const data = planeDataDirectory(true);
const paths = vaultPaths(data);
const desktopData = join(data, "desktop");
mkdirSync(desktopData, { recursive: true, mode: 0o700 });
app.setPath("userData", desktopData);
app.setAppUserModelId("com.hjgyhfyh.plane");
if (process.platform === "win32") {
  try {
    app.setToastActivatorCLSID("{7E6B58C4-3B1D-4F2A-9A7E-6D2C4B8F1A20}");
  } catch {
    // Electron keeps its generated toast activator when the platform rejects a fixed CLSID.
  }
}
app.setName("Plane");
const settingsFile = join(desktopData, "settings.json");
let appSettings = loadAppSettings(settingsFile);
const autoStartLaunch = isAutoStartLaunch(process.argv);

let window;
let tray = null;
let service;
let stopping = Promise.resolve();
let origin;
let token;
let generation = 0;
let unlocking = false;
let lastActivity = Date.now();
let quitting = false;
let uiLocale = "ru";
let localeChosen = false;
const icon = fileURLToPath(new URL("./icon.ico", import.meta.url));
const preload = fileURLToPath(new URL("./preload.cjs", import.meta.url));
const lockedPage = new URL("./locked.html", import.meta.url).href;
const texts = (locale = uiLocale) => uiText[validLanguage(locale) ? locale : "ru"];
const systemLocale = () => {
  const language = app.getLocale().toLowerCase();
  if (language.startsWith("zh")) return "zh-CN";
  if (language.startsWith("ru")) return "ru";
  if (language.startsWith("es")) return "es";
  if (language.startsWith("en")) return "en";
  return "ru";
};
function codedError(code, message = code) {
  return Object.assign(new Error(message), { code });
}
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

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

function showLoginNotification({ title, body }) {
  if (!Notification.isSupported()) return false;
  const notification = new Notification({ title, body });
  notification.on("click", showWindow);
  notification.show();
  return true;
}

const loginWatcher = createLoginWatcher({
  isEnabled: () => appSettings.loginNotifications,
  show: showLoginNotification,
});

function buildTrayMenu() {
  const trayText = texts().desktopSettings;
  return Menu.buildFromTemplate(trayMenuTemplate({
    onOpen: showWindow,
    onLock: () => { void lockAndShow(); },
    onQuit: () => app.quit(),
    labels: { open: trayText.trayOpen, lock: trayText.trayLock, quit: trayText.trayQuit },
  }));
}

function syncTray(enabled) {
  if (!enabled) {
    if (tray) {
      tray.destroy();
      tray = null;
    }
    return true;
  }
  try {
    if (!tray) {
      tray = new Tray(icon);
      tray.setToolTip("Plane");
      tray.on("click", showWindow);
      tray.on("double-click", showWindow);
    }
    tray.setContextMenu(buildTrayMenu());
    return true;
  } catch {
    if (tray) {
      try { tray.destroy(); } catch { /* Ignore a tray that is already gone. */ }
    }
    tray = null;
    return false;
  }
}

async function lockAndShow() {
  loginWatcher.stop();
  await lockVault().catch(() => {});
  showWindow();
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
    const timer = setTimeout(() => finish(codedError("VAULT_SERVICE_TIMEOUT")), 120_000);
    child.once("error", (error) => finish(error));
    child.once("exit", () => {
      finish(codedError("VAULT_SERVICE_STOPPED"));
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
      else finish(codedError(result?.code || "VAULT_SERVICE_START_FAILED", result?.error));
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
  loginWatcher.stop();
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
    return { error: "VAULT_UNLOCK_BUSY" };
  }
  unlocking = true;
  const attempt = generation;
  let key;
  try {
    await stopping;
    if (recover) {
      if (!existsSync(paths.recovery)) throw codedError("VAULT_RECOVERY_MISSING");
      const lock = texts().lock;
      const confirm = await dialog.showMessageBox(window, {
        type: "warning", title: lock.recoveryTitle,
        message: lock.recoveryMessage,
        detail: lock.recoveryDetail,
        buttons: [lock.recoveryCancel, lock.recoveryConfirm], cancelId: 0, defaultId: 0,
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
    const code = error?.code && texts().errors[error.code] ? error.code : "VAULT_OPEN_FAILED";
    return { error: code, message: error?.message };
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
    backgroundColor: "#11121e",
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
  window.once("ready-to-show", () => {
    if (!(autoStartLaunch && appSettings.trayEnabled)) window.show();
  });
  window.on("close", (event) => {
    if (quitting || !appSettings.trayEnabled) return;
    event.preventDefault();
    loginWatcher.stop();
    window.hide();
    void lockVault().catch(() => {});
  });
  window.on("closed", () => loginWatcher.stop());
  contents.on("render-process-gone", () => loginWatcher.stop());
  if (!syncTray(appSettings.trayEnabled) && appSettings.trayEnabled) {
    appSettings = { ...appSettings, trayEnabled: false };
    try {
      saveAppSettings(settingsFile, appSettings);
    } catch {
      // The next start will retry the disabled default.
    }
  }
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
  app.on("second-instance", (_, argv) => {
    if (isAutoStartLaunch(argv)) return;
    showWindow();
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
  const settingsSnapshot = () => ({ ...appSettings });
  const broadcastSettings = () => {
    if (window && !window.isDestroyed()) window.webContents.send("plane:desktop-settings-changed", settingsSnapshot());
  };
  ipcMain.handle("plane:desktop-settings", (event) => {
    if (!trustedFrame(event, (url) => isAppPage(url) || url === lockedPage)) return null;
    return settingsSnapshot();
  });
  ipcMain.handle("plane:set-desktop-setting", (event, key, value) => {
    const messages = texts().desktopSettings;
    if (!trustedFrame(event, isAppPage)) {
      return { settings: settingsSnapshot(), error: messages.errorLocked };
    }
    if (typeof key !== "string" || !Object.hasOwn(appSettings, key) || typeof value !== "boolean") {
      return { settings: settingsSnapshot(), error: messages.errorInvalid };
    }
    if (appSettings[key] === value) return { settings: settingsSnapshot() };
    const previous = appSettings;
    const next = { ...appSettings, [key]: value };
    if (key === "trayEnabled" && !syncTray(value)) {
      return { settings: settingsSnapshot(), error: messages.errorTray };
    }
    if (key === "autoStart") {
      const applied = applyAutoStart(value, {
        platform: process.platform,
        executablePath: process.execPath,
        setLoginItemSettings: (options) => app.setLoginItemSettings(options),
      });
      if (!applied) {
        return { settings: settingsSnapshot(), error: messages.errorAutoStart };
      }
    }
    try {
      saveAppSettings(settingsFile, next);
    } catch {
      if (key === "trayEnabled") syncTray(previous.trayEnabled);
      if (key === "autoStart") {
        applyAutoStart(previous.autoStart, {
          platform: process.platform,
          executablePath: process.execPath,
          setLoginItemSettings: (options) => app.setLoginItemSettings(options),
        });
      }
      return { settings: settingsSnapshot(), error: messages.errorSave };
    }
    appSettings = next;
    broadcastSettings();
    return { settings: settingsSnapshot() };
  });
  ipcMain.on("plane:quit", (event) => {
    if (trustedFrame(event, isAppPage)) app.quit();
  });
  ipcMain.handle("plane:login-watch-start", (event, accountId, locale) => {
    if (!trustedFrame(event, isAppPage)) return null;
    return loginWatcher.start(accountId, locale);
  });
  ipcMain.on("plane:login-watch-stop", (event, sessionToken) => {
    if (!trustedFrame(event, (url) => isAppPage(url) || url === lockedPage)) return;
    loginWatcher.stop(Number.isInteger(sessionToken) ? sessionToken : undefined);
  });
  ipcMain.on("plane:login-event", (event, accountId, id) => {
    if (!trustedFrame(event, isAppPage)) return;
    loginWatcher.notify(accountId, id);
  });
  ipcMain.handle("plane:vault-state", (event) => {
    if (!trustedFrame(event, (url) => url === lockedPage)) return null;
    return {
      configured: existsSync(paths.key),
      canRecover: existsSync(paths.key) && existsSync(paths.recovery),
      legacySettings: existsSync(join(data, ".env")),
      locale: uiLocale,
      text: texts(),
    };
  });
  ipcMain.handle("plane:set-locale", (event, locale) => {
    if (!trustedFrame(event, isAppPage) || !validLanguage(locale)) return false;
    uiLocale = locale;
    localeChosen = true;
    if (tray) syncTray(true);
    return true;
  });
  ipcMain.handle("plane:unlock", (event, password) => unlock(event, password));
  ipcMain.handle("plane:recover", (event, password) => unlock(event, password, true));
  app.whenReady().then(() => {
    if (!localeChosen) uiLocale = systemLocale();
    return openWindow();
  }).catch((error) => {
    void stopService();
    dialog.showErrorBox("Plane", `${texts().lock.openFailed}\n\n${error.message}`);
    app.exit(1);
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    loginWatcher.stop();
    void lockVault(false).finally(() => app.quit());
  });
}
