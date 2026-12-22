import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, net, powerMonitor, safeStorage, session, shell } from "electron";
import { createDiagnostics } from "../diagnostics.js";
import { planeDataDirectory } from "../plane-paths.js";
import { readTheme, validTheme, windowBackgroundColor, writeTheme } from "../theme-settings.js";
import { vaultPaths } from "../vault-paths.js";
import { normalizeBackupOptions } from "../backup-options.js";
import {
  backupConfirmation, backupFileName, createExportPermit, ensureExtension, exportOptionsProblem, isSyncedPath,
  passwordProblem, sessionExportName, sessionsConfirmation,
} from "./backup-dialogs.mjs";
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
const diagnostics = createDiagnostics({ directory: data, version: app.getVersion() });

/** @typedef {import("electron").BrowserWindow} ElectronBrowserWindow */
/** @typedef {import("node:child_process").ChildProcess} ChildProcess */

/** @type {ElectronBrowserWindow} */
let window;
/** @type {ChildProcess | null} */
let service = null;
/** @type {Buffer | null} */
let vaultKey = null;
let stopping = /** @type {Promise<void>} */ (Promise.resolve());
/** @type {string | null} */
let origin = null;
/** @type {string | null} */
let token = null;
let generation = 0;
let unlocking = false;
let lastActivity = Date.now();
let quitting = false;
const icon = fileURLToPath(new URL("./icon.ico", import.meta.url));
const preload = fileURLToPath(new URL("./preload.cjs", import.meta.url));
const lockedPage = new URL("./locked.html", import.meta.url).href;
const releaseChecker = createReleaseChecker({
  currentVersion: app.getVersion(), cacheFile: join(desktopData, "releases.json"),
  /** @param {string} url @param {RequestInit} [options] */
  fetcher: (url, options) => /** @type {Promise<Response>} */ (net.fetch(url, /** @type {any} */ (options))), diagnostics,
});

/** @param {unknown} url */
function isAppPage(url) {
  return typeof url === "string" && origin !== null && (url === origin || url.startsWith(origin + "/"));
}

/**
 * @param {any} event
 * @param {(url: string) => boolean} page
 */
function trustedFrame(event, page) {
  const contents = window?.webContents;
  return Boolean(contents && event.sender === contents && event.senderFrame &&
    event.senderFrame === contents.mainFrame && page(event.senderFrame.url));
}

/** @type {Map<string, { resolve: (value: any) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
const servicePending = new Map();

/** @param {Error} error */
function rejectServiceRequests(error) {
  for (const request of servicePending.values()) {
    clearTimeout(request.timer);
    request.reject(error);
  }
  servicePending.clear();
}

/**
 * @param {Record<string, any>} command
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
function sendServiceCommand(command, timeoutMs = 120_000) {
  const child = service;
  if (!child?.connected) return Promise.reject(new Error("Служба Plane не запущена."));
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      servicePending.delete(requestId);
      reject(new Error("Служба Plane не ответила вовремя."));
    }, timeoutMs);
    servicePending.set(requestId, { resolve, reject, timer });
    child.send({ ...command, requestId }, (error) => {
      if (!error) return;
      clearTimeout(timer);
      servicePending.delete(requestId);
      reject(error);
    });
  });
}

/**
 * @param {string} desktopToken
 * @param {Buffer} key
 * @param {{recover?: boolean, restore?: {path: string, password: string}}} [options]
 * @returns {Promise<number>}
 */
function startService(desktopToken, key, { recover = false, restore } = {}) {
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
    /** @param {Error | null} error @param {number} [port] */
    const finish = (error, port) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(/** @type {number} */ (port));
    };
    const timer = setTimeout(() => finish(new Error("Локальная служба Plane не ответила.")), 120_000);
    child.once("error", (error) => finish(error));
    child.once("exit", (exitCode) => {
      finish(new Error("Локальная служба Plane остановилась."));
      if (service !== child) return;
      service = null;
      rejectServiceRequests(new Error("Локальная служба Plane остановилась."));
      if (origin && !quitting) void lockVault().catch(() => {});
    });
    let sent = false;
    child.on("message", (message) => {
      const typed = /** @type {{ ready?: boolean, port?: number, error?: string, type?: string, requestId?: string, ok?: boolean, result?: any }} */ (message);
      if (typed?.type === "response" && typeof typed.requestId === "string") {
        const request = servicePending.get(typed.requestId);
        if (request) {
          clearTimeout(request.timer);
          servicePending.delete(typed.requestId);
          if (typed.ok) request.resolve(typed.result);
          else request.reject(new Error(typed.error || "Не удалось выполнить операцию."));
        }
        return;
      }
      if (typed?.ready === true && !sent) {
        sent = true;
        const keyBytes = [...key];
        child.send({
          token: desktopToken, keyBytes, recover,
          ...(restore ? { restore } : {}),
        }, (error) => {
          keyBytes.fill(0);
          if (error) finish(error);
        });
      } else if (Number.isInteger(typed?.port) && /** @type {number} */ (typed.port) > 0) finish(null, typed.port);
      else finish(new Error(typed?.error || "Не удалось открыть хранилище Plane."));
    });
  });
}

function stopService() {
  const child = service;
  if (!child) return stopping;
  service = null;
  rejectServiceRequests(new Error("Служба Plane остановлена."));
  stopping = /** @type {Promise<void>} */ (new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(undefined);
      return;
    }
    const timer = setTimeout(() => child.kill(), 8_000);
    const exited = () => {
      clearTimeout(timer);
      resolve(undefined);
    };
    child.once("exit", exited);
    child.once("error", exited);
    if (child.connected) child.disconnect();
  }));
  return stopping;
}

/** @param {boolean} [navigate] @returns {Promise<void>} */
async function lockVault(navigate = true) {
  const started = Date.now();
  const wasUnlocked = Boolean(origin);
  generation++;
  origin = null;
  token = null;
  if (vaultKey) {
    vaultKey.fill(0);
    vaultKey = null;
  }
  const closed = stopService();
  if (navigate && window && !window.isDestroyed()) {
    await window.loadURL(lockedPage).catch(() => {});
    if (!window.isDestroyed() && window.webContents.getURL() === lockedPage && process.platform === "win32") {
      window.setContentProtection(false);
    }
  }
  await closed;
  if (wasUnlocked) {
    diagnostics.record({
      module: "desktop", event: "VAULT_LOCK", result: "OK", count: 1,
      durationMs: Math.min(86_400_000, Math.max(0, Date.now() - started)),
    });
  }
}

/** @param {any} event @param {string} password @param {boolean} [recover] */
async function unlock(event, password, recover = false) {
  if (!trustedFrame(event, (url) => url === lockedPage) || unlocking) {
    return { error: "Разблокировка уже выполняется или окно недоступно." };
  }
  const started = Date.now();
  const unlockDuration = () => Math.min(86_400_000, Math.max(0, Date.now() - started));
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
      if (confirm.response !== 1) {
        diagnostics.record({ module: "desktop", event: "VAULT_UNLOCK", result: "CANCELLED", count: 1, durationMs: unlockDuration() });
        return {};
      }
    }
    if (attempt !== generation) return {};
    key = await unlockVaultKey({ directory: data, password, safeStorage, allowCreate: !recover });
    if (attempt !== generation) return {};
    if (vaultKey) vaultKey.fill(0);
    vaultKey = Buffer.from(key);
    const desktopToken = randomUUID();
    const port = await startService(desktopToken, key, { recover });
    if (attempt !== generation || !key) {
      if (vaultKey) {
        vaultKey.fill(0);
        vaultKey = null;
      }
      return {};
    }
    token = desktopToken;
    origin = `http://127.0.0.1:${port}`;
    lastActivity = Date.now();
    await window.loadURL(origin);
    diagnostics.record({ module: "desktop", event: "VAULT_UNLOCK", result: "OK", count: 1, durationMs: unlockDuration() });
    return { ok: true };
  } catch (error) {
    const restoreScreen = Boolean(origin);
    origin = null;
    token = null;
    if (vaultKey) {
      vaultKey.fill(0);
      vaultKey = null;
    }
    await stopService();
    if (restoreScreen && window && !window.isDestroyed()) await window.loadURL(lockedPage).catch(() => {});
    diagnostics.record({ module: "desktop", event: "VAULT_UNLOCK", result: "ERROR", count: 1, durationMs: unlockDuration() });
    return { error: /** @type {{ message?: string }} */ (error).message || "Не удалось открыть хранилище Plane." };
  } finally {
    key?.fill(0);
    unlocking = false;
  }
}

async function confirmSyncedPath(filePath) {
  if (!isSyncedPath(filePath)) return true;
  const answer = await dialog.showMessageBox(window, {
    type: "warning", title: "Синхронизируемая папка",
    message: "Выбранная папка синхронизируется с облаком",
    detail: "Файл может попасть на другие устройства и в облачные резервные копии. Храните действующие сессии и копии отдельно.",
    buttons: ["Выбрать другую папку", "Продолжить"], cancelId: 0, defaultId: 0,
  });
  return answer.response === 1;
}

async function exportSession(id, format) {
  if (typeof id !== "string" || !/^\d{1,20}$/.test(id) || !["session", "tdata"].includes(format) || !service?.connected) {
    return { error: "Экспорт сессии доступен только в приложении Plane для Windows." };
  }
  const confirmation = await dialog.showMessageBox(window, {
    type: "warning", title: "Экспорт сессии Telegram",
    message: format === "tdata"
      ? "Экспортировать действующую авторизацию в папку tdata для Telegram Desktop?"
      : "Экспортировать действующую авторизацию в файл .session для Telethon или Pyrogram?",
    detail: "Файл даёт полный доступ к выбранному аккаунту Telegram. Это независимая копия для другого клиента: храните её отдельно и не подключайтесь к одной сессии из двух клиентов одновременно.",
    buttons: ["Отмена", "Экспортировать"], cancelId: 0, defaultId: 0,
  });
  if (confirmation.response !== 1) return { canceled: true };
  const extension = format === "session" ? ".session" : ".zip";
  const saved = await dialog.showSaveDialog(window, {
    title: "Экспорт сессии Telegram",
    defaultPath: join(app.getPath("documents"), sessionExportName(format)),
    filters: format === "session"
      ? [{ name: "Сессия Telethon или Pyrogram", extensions: ["session"] }]
      : [{ name: "Архив tdata для Telegram Desktop", extensions: ["zip"] }],
  });
  if (saved.canceled || !saved.filePath) return { canceled: true };
  const filePath = ensureExtension(saved.filePath, extension);
  if (!await confirmSyncedPath(filePath)) return { canceled: true };
  const permit = createExportPermit({
    action: format === "tdata" ? "export-tdata" : "export-session",
    path: filePath, accountId: id, format,
  });
  try {
    return await sendServiceCommand({ type: "export-session", permit, accountId: id, format });
  } catch (error) {
    return { error: error.message || "Не удалось экспортировать сессию." };
  }
}

async function exportBackup(options) {
  const problem = exportOptionsProblem(options, options?.password);
  if (problem) return { error: problem };
  if (!service?.connected) return { error: "Служба Plane не запущена." };
  const normalized = normalizeBackupOptions(options);
  const confirmation = await dialog.showMessageBox(window, {
    type: "question", ...backupConfirmation(normalized),
    buttons: ["Отмена", "Создать копию"], cancelId: 0, defaultId: 0,
  });
  if (confirmation.response !== 1) return { canceled: true };
  if (normalized.sessions) {
    const sessionsReply = await dialog.showMessageBox(window, {
      type: "warning", ...sessionsConfirmation(normalized),
      buttons: ["Отмена", "Включить сессии"], cancelId: 0, defaultId: 0,
    });
    if (sessionsReply.response !== 1) return { canceled: true };
  }
  const saved = await dialog.showSaveDialog(window, {
    title: "Резервная копия Plane",
    defaultPath: join(app.getPath("documents"), backupFileName()),
    filters: [{ name: "Резервная копия Plane", extensions: ["planebackup"] }],
  });
  if (saved.canceled || !saved.filePath) return { canceled: true };
  const filePath = ensureExtension(saved.filePath, ".planebackup");
  if (!await confirmSyncedPath(filePath)) return { canceled: true };
  const permit = createExportPermit({
    action: "export-backup", path: filePath,
    ...(normalized.accounts ? { accounts: normalized.accounts } : {}),
  });
  try {
    return await sendServiceCommand({
      type: "export-backup", permit, options: normalized, password: options.password,
    }, 180_000);
  } catch (error) {
    return { error: error.message || "Не удалось создать резервную копию Plane." };
  }
}

async function restoreBackup(password) {
  const problem = passwordProblem(password);
  if (problem) return { error: problem };
  if (!service?.connected || !vaultKey) return { error: "Служба Plane не запущена." };
  const picked = await dialog.showOpenDialog(window, {
    title: "Восстановление Plane", properties: ["openFile"],
    filters: [{ name: "Резервная копия Plane", extensions: ["planebackup"] }],
  });
  if (picked.canceled || !picked.filePaths?.[0]) return { canceled: true };
  const confirmation = await dialog.showMessageBox(window, {
    type: "warning", title: "Восстановление Plane",
    message: "Заменить данные Plane данными из резервной копии?",
    detail: "Текущие профили, метки и настройки будут заменены. Перед заменой текущая база сохраняется отдельным файлом. Для восстановления нужен пароль копии; без него восстановление невозможно.",
    buttons: ["Отмена", "Восстановить"], cancelId: 0, defaultId: 0,
  });
  if (confirmation.response !== 1) return { canceled: true };
  const newToken = randomUUID();
  const attemptKey = Buffer.from(vaultKey);
  token = null;
  origin = null;
  let restored = false;
  await stopService();
  try {
    const port = await startService(newToken, attemptKey, { restore: { path: picked.filePaths[0], password } });
    restored = true;
    token = newToken;
    origin = `http://127.0.0.1:${port}`;
    lastActivity = Date.now();
    await window.loadURL(origin);
    return { ok: true };
  } catch (error) {
    const restoreError = error?.message || "Не удалось восстановить резервную копию.";
    let recoveryError = null;
    if (restored) {
      recoveryError = error;
    } else {
      await stopService();
      try {
        const fallbackToken = randomUUID();
        const fallbackKey = vaultKey ? Buffer.from(vaultKey) : null;
        if (!fallbackKey || fallbackKey.length !== 32) throw new Error("Ключ хранилища недоступен. Разблокируйте Plane заново.");
        try {
          const port = await startService(fallbackToken, fallbackKey, {});
          token = fallbackToken;
          origin = `http://127.0.0.1:${port}`;
          lastActivity = Date.now();
        } finally {
          fallbackKey.fill(0);
        }
        await window.loadURL(origin);
      } catch (fallbackFailure) {
        recoveryError = fallbackFailure;
        origin = null;
        token = null;
        await stopService();
        if (window && !window.isDestroyed()) await window.loadURL(lockedPage).catch(() => {});
      }
    }
    if (window && !window.isDestroyed()) {
      await dialog.showMessageBox(window, {
        type: "error", title: "Восстановление Plane", message: restoreError,
        detail: restored
          ? "Резервная копия применена, но окно Plane не удалось обновить. Перезапустите Plane."
          : recoveryError
            ? "Не удалось снова открыть хранилище. Разблокируйте Plane мастер-паролем."
            : "Текущая база Plane не изменена.",
      });
    }
    return { error: restoreError };
  } finally {
    attemptKey.fill(0);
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
    if (vaultKey) vaultKey.fill(0);
    vaultKey = Buffer.from(key);
    const desktopToken = randomUUID();
    const port = await startService(desktopToken, key, {});
    if (attempt !== generation) {
      if (vaultKey) {
        vaultKey.fill(0);
        vaultKey = null;
      }
      return {};
    }
    token = desktopToken;
    origin = `http://127.0.0.1:${port}`;
    lastActivity = Date.now();
    await window.loadURL(origin);
    return { ok: true };
  } catch (error) {
    const restoreScreen = Boolean(origin);
    origin = null;
    token = null;
    if (vaultKey) {
      vaultKey.fill(0);
      vaultKey = null;
    }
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
  /** @param {unknown} contents @param {string} permission @param {string} url */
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
    contents.on(/** @type {any} */ (eventName), (/** @type {any} */ event, /** @type {string} */ url) => {
      if (!isAppPage(url) && url !== lockedPage) event.preventDefault();
    });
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
  ipcMain.handle("plane:save-diagnostics", async (event) => {
    if (!trustedFrame(event, isAppPage)) return null;
    let archive;
    try {
      archive = await diagnostics.archive();
    } catch {
      diagnostics.record({ module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "ERROR", count: 0 });
      return { saved: false, error: "archive" };
    }
    const stamp = new Date().toISOString().slice(0, 10);
    let choice;
    try {
      choice = await dialog.showSaveDialog(window, {
        title: "Сохранить архив диагностики",
        defaultPath: join(app.getPath("downloads"), `plane-diagnostics-${stamp}.zip`),
        filters: [{ name: "Архив ZIP", extensions: ["zip"] }],
      });
    } catch {
      diagnostics.record({
        module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "ERROR",
        operationId: archive.operationId, count: archive.entryCount,
      });
      return { saved: false, error: "dialog" };
    }
    if (choice.canceled || !choice.filePath) {
      diagnostics.record({
        module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "CANCELLED",
        operationId: archive.operationId, count: archive.entryCount,
      });
      return { saved: false, canceled: true };
    }
    try {
      await writeFile(choice.filePath, archive.buffer, { mode: 0o600 });
      diagnostics.record({
        module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "SAVED",
        operationId: archive.operationId, count: archive.entryCount,
      });
      return { saved: true, fileName: basename(choice.filePath), entries: archive.entryCount };
    } catch {
      diagnostics.record({
        module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "ERROR",
        operationId: archive.operationId, count: archive.entryCount,
      });
      return { saved: false, error: "save" };
    }
  });
  ipcMain.handle("plane:protect-login-codes", (event, protect) => {
    if (!trustedFrame(event, isAppPage) || typeof protect !== "boolean" || process.platform !== "win32") return false;
    window.setContentProtection(protect);
    return window.isContentProtected() === protect;
  });
  ipcMain.handle("plane:export-session", (event, id, format) => {
    if (!trustedFrame(event, isAppPage)) return { error: "Окно Plane недоступно для экспорта." };
    return exportSession(id, format);
  });
  ipcMain.handle("plane:export-backup", (event, options) => {
    if (!trustedFrame(event, isAppPage)) return { error: "Окно Plane недоступно для резервной копии." };
    return exportBackup(options);
  });
  ipcMain.handle("plane:restore-backup", (event, password) => {
    if (!trustedFrame(event, isAppPage)) return { error: "Окно Plane недоступно для восстановления." };
    return restoreBackup(password);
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
