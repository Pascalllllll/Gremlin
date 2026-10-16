const { contextBridge, ipcRenderer } = require("electron");

const listeners = new Set();
ipcRenderer.on("hotkey", (_e, action) => listeners.forEach((fn) => fn(action)));

contextBridge.exposeInMainWorld("gremlin", {
  platform: process.platform,
  mic: {
    status: () => ipcRenderer.invoke("mic:status"),
    create: () => ipcRenderer.invoke("mic:create"),
  },
  onHotkey(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  setHotkeys: (on) => ipcRenderer.invoke("hotkeys:set", on),
  setTray: (state) => ipcRenderer.send("tray:state", state),
  setKeepRunning: (on) => ipcRenderer.send("keep-running", on),
  openExternal: (url) => ipcRenderer.send("open-external", url),
});
