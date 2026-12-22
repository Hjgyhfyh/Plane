const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("planeDesktop", {
  minimize: () => ipcRenderer.send("plane:window", "minimize"),
  toggleMaximize: () => ipcRenderer.send("plane:window", "maximize"),
  close: () => ipcRenderer.send("plane:window", "close"),
  onMaximized(callback) {
    const listener = (_, maximized) => callback(maximized);
    ipcRenderer.on("plane:maximized", listener);
    return () => ipcRenderer.removeListener("plane:maximized", listener);
  },
});
