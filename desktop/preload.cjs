const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("planeDesktop", {
  minimize: () => ipcRenderer.send("plane:window", "minimize"),
  toggleMaximize: () => ipcRenderer.send("plane:window", "maximize"),
  close: () => ipcRenderer.send("plane:window", "close"),
  activity: () => ipcRenderer.send("plane:activity"),
  lock: () => ipcRenderer.send("plane:lock"),
  releaseStatus: () => ipcRenderer.invoke("plane:release-status"),
  checkReleases: () => ipcRenderer.invoke("plane:check-releases"),
  openReleases: () => ipcRenderer.invoke("plane:open-releases"),
  saveDiagnostics: () => ipcRenderer.invoke("plane:save-diagnostics"),
  protectLoginCodes: (/** @type {boolean} */ enabled) => ipcRenderer.invoke("plane:protect-login-codes", enabled),
  exportSession: (/** @type {string} */ id, /** @type {string} */ format) =>
    ipcRenderer.invoke("plane:export-session", id, format),
  exportBackup: (/** @type {any} */ options) => ipcRenderer.invoke("plane:export-backup", options),
  restoreBackup: (/** @type {string} */ password) => ipcRenderer.invoke("plane:restore-backup", password),
  vaultState: () => ipcRenderer.invoke("plane:vault-state"),
  getTheme: () => ipcRenderer.sendSync("plane:theme-get"),
  setTheme: (theme) => ipcRenderer.invoke("plane:theme-set", theme),
  helloAvailability: () => ipcRenderer.invoke("plane:hello-availability"),
  unlock: (/** @type {string} */ password) => ipcRenderer.invoke("plane:unlock", password),
  unlockHello: () => ipcRenderer.invoke("plane:unlock-hello"),
  recover: (/** @type {string} */ password) => ipcRenderer.invoke("plane:recover", password),
  onMaximized(/** @type {(maximized: boolean) => void} */ callback) {
    const listener = (/** @type {unknown} */ _, /** @type {boolean} */ maximized) => callback(maximized);
    ipcRenderer.on("plane:maximized", listener);
    return () => ipcRenderer.removeListener("plane:maximized", listener);
  },
});
