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
  protectLoginCodes: (enabled) => ipcRenderer.invoke("plane:protect-login-codes", enabled),
  vaultState: () => ipcRenderer.invoke("plane:vault-state"),
  getTheme: () => ipcRenderer.sendSync("plane:theme-get"),
  setTheme: (theme) => ipcRenderer.invoke("plane:theme-set", theme),
  helloAvailability: () => ipcRenderer.invoke("plane:hello-availability"),
  unlock: (password) => ipcRenderer.invoke("plane:unlock", password),
  unlockHello: () => ipcRenderer.invoke("plane:unlock-hello"),
  recover: (password) => ipcRenderer.invoke("plane:recover", password),
  onMaximized(callback) {
    const listener = (_, maximized) => callback(maximized);
    ipcRenderer.on("plane:maximized", listener);
    return () => ipcRenderer.removeListener("plane:maximized", listener);
  },
});
