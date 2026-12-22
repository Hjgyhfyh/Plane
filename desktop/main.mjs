import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import updater from "electron-updater";

const data = join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "Plane");
const desktopData = join(data, "desktop");
mkdirSync(desktopData, { recursive: true });
app.setPath("userData", desktopData);
app.setAppUserModelId("com.hjgyhfyh.plane");
app.setName("Plane");

let window;
let service;
let origin;
const icon = fileURLToPath(new URL("./icon.ico", import.meta.url));
const preload = fileURLToPath(new URL("./preload.cjs", import.meta.url));

function isAppPage(url) {
  return typeof url === "string" && (url === origin || url.startsWith(origin + "/"));
}

function checkUpdates() {
  if (!app.isPackaged || process.platform !== "win32") return;
  const { autoUpdater } = updater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", () => {});
  const check = () => { void autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(check, 10_000).unref();
  setInterval(check, 10 * 60_000).unref();
}

function startService(token) {
  return new Promise((resolve, reject) => {
    service = fork(fileURLToPath(new URL("./service.mjs", import.meta.url)), [], {
      execPath: join(process.resourcesPath, "runtime", "node.exe"),
      execArgv: [],
      cwd: app.getAppPath(),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    const timer = setTimeout(() => reject(new Error("Локальная служба Plane не ответила.")), 15_000);
    service.once("error", (error) => { clearTimeout(timer); reject(error); });
    service.once("exit", () => { clearTimeout(timer); reject(new Error("Локальная служба Plane остановилась.")); });
    service.once("message", (result) => {
      clearTimeout(timer);
      if (Number.isInteger(result?.port) && result.port > 0) resolve(result.port);
      else reject(new Error(result?.error || "Не удалось запустить локальную службу Plane."));
    });
    service.send({ token });
  });
}

async function openWindow() {
  const token = randomUUID();
  origin = `http://127.0.0.1:${await startService(token)}`;

  const browserSession = session.fromPartition("plane");
  browserSession.webRequest.onBeforeSendHeaders((details, done) => {
    const requestHeaders = isAppPage(details.url)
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
    contents.on(eventName, (event, url) => { if (!isAppPage(url)) event.preventDefault(); });
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (url === "https://my.telegram.org/apps") void shell.openExternal(url);
    return { action: "deny" };
  });
  await window.loadURL(origin);
  checkUpdates();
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
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
        !isAppPage(event.senderFrame.url)) return;
    if (action === "minimize") window.minimize();
    if (action === "maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    }
    if (action === "close") window.close();
  });
  app.whenReady().then(openWindow).catch((error) => {
    if (service?.connected) service.disconnect();
    dialog.showErrorBox("Plane", "Не удалось открыть приложение.\n\n" + error.message);
    app.exit(1);
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => { if (service?.connected) service.disconnect(); });
}
