import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, net, powerMonitor, safeStorage, session, shell } from "electron";
import { planeDataDirectory } from "../plane-paths.js";
import { vaultPaths } from "../vault-paths.js";
import {
  backupFileName, backupIncludesText, createExportPermit, ensureExtension, exportOptionsProblem, isSyncedPath,
  passwordProblem, sessionExportName,
} from "./backup-dialogs.mjs";
import { createReleaseChecker, releasesPage } from "./releases.mjs";
import { unlockVaultKey } from "./vault-key.mjs";

const data = planeDataDirectory(true);
const paths = vaultPaths(data);
const desktopData = join(data, "desktop");
mkdirSync(desktopData, { recursive: true, mode: 0o700 });
app.setPath("userData", desktopData);
app.setAppUserModelId("com.hjgyhfyh.plane");
app.setName("Plane");

let window;
let service;
let vaultKey;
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

const servicePending = new Map();

function rejectServiceRequests(error) {
  for (const request of servicePending.values()) {
    clearTimeout(request.timer);
    request.reject(error);
  }
  servicePending.clear();
}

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
    const finish = (error, port) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(port);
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
    child.on("message", (raw) => {
      const result = /** @type {any} */ (raw);
      if (result?.type === "response" && typeof result.requestId === "string") {
        const request = servicePending.get(result.requestId);
        if (request) {
          clearTimeout(request.timer);
          servicePending.delete(result.requestId);
          if (result.ok) request.resolve(result.result);
          else request.reject(new Error(result.error || "Не удалось выполнить операцию."));
        }
        return;
      }
      if (result?.ready === true && !sent) {
        sent = true;
        const keyBytes = [...key];
        child.send({
          token: desktopToken, keyBytes, recover,
          ...(restore ? { restore } : {}),
        }, (error) => {
          keyBytes.fill(0);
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
  rejectServiceRequests(new Error("Служба Plane остановлена."));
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
  const normalized = { sessions: options.sessions, credentials: options.credentials, proxy: options.proxy };
  const confirmation = await dialog.showMessageBox(window, {
    type: "question", title: "Резервная копия Plane",
    message: "Создать зашифрованную резервную копию Plane?",
    detail: `Будут сохранены ${backupIncludesText(normalized)}. Копия шифруется паролем: без пароля восстановить её невозможно.`,
    buttons: ["Отмена", "Создать копию"], cancelId: 0, defaultId: 0,
  });
  if (confirmation.response !== 1) return { canceled: true };
  if (normalized.sessions) {
    const sessionsConfirmation = await dialog.showMessageBox(window, {
      type: "warning", title: "Сессии в резервной копии",
      message: "Включить действующие сессии Telegram в резервную копию?",
      detail: "Любой, у кого будет файл копии и пароль, сможет войти в выбранные аккаунты. Включайте сессии только при необходимости и храните копию отдельно.",
      buttons: ["Отмена", "Включить сессии"], cancelId: 0, defaultId: 0,
    });
    if (sessionsConfirmation.response !== 1) return { canceled: true };
  }
  const saved = await dialog.showSaveDialog(window, {
    title: "Резервная копия Plane",
    defaultPath: join(app.getPath("documents"), backupFileName()),
    filters: [{ name: "Резервная копия Plane", extensions: ["planebackup"] }],
  });
  if (saved.canceled || !saved.filePath) return { canceled: true };
  const filePath = ensureExtension(saved.filePath, ".planebackup");
  if (!await confirmSyncedPath(filePath)) return { canceled: true };
  const permit = createExportPermit({ action: "export-backup", path: filePath });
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
    return {
      configured: existsSync(paths.key),
      canRecover: existsSync(paths.key) && existsSync(paths.recovery),
      legacySettings: existsSync(join(data, ".env")),
    };
  });
  ipcMain.handle("plane:unlock", (event, password) => unlock(event, password));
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
