const { app, BrowserWindow, ipcMain, globalShortcut, Tray, Menu, nativeImage, shell, session } = require("electron");
const path = require("node:path");
const { VirtualMic } = require("./virtualmic.cjs");

// Global hotkeys on GNOME/KDE Wayland go through the desktop portal.
app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");

const DEV = process.env.GREMLIN_DEV;
const mic = new VirtualMic();
let win = null;
let tray = null;
let keepRunning = true;
let quitting = false;
let trayState = { on: true, preset: "Normal" };

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => show());

function show() {
  if (!win) return createWindow();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    title: "Gremlin",
    backgroundColor: "#121712",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      // Audio must keep flowing while the window is hidden behind Discord or in the tray.
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("close", (e) => {
    if (keepRunning && !quitting && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => (win = null));
  if (DEV) win.loadURL(DEV);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

function send(action) {
  win && !win.isDestroyed() && win.webContents.send("hotkey", action);
}

function buildTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "..", "build", "tray.png"));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip("Gremlin");
  tray.on("click", show);
  refreshTray();
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Voice: ${trayState.on ? trayState.preset : "changer off"}`, enabled: false },
      { type: "separator" },
      { label: "Show Gremlin", click: show },
      { label: trayState.on ? "Turn changer off" : "Turn changer on", click: () => send("toggle") },
      { label: "Back to normal voice", click: () => send("preset:0") },
      { type: "separator" },
      { label: "Quit Gremlin", click: () => ((quitting = true), app.quit()) },
    ]),
  );
}

function registerHotkeys(on) {
  globalShortcut.unregisterAll();
  if (!on) return { ok: true, failed: [] };
  const failed = [];
  for (let i = 0; i <= 9; i++) {
    const acc = `CommandOrControl+Alt+${i}`;
    if (!globalShortcut.register(acc, () => send(`preset:${i}`))) failed.push(acc);
  }
  if (!globalShortcut.register("CommandOrControl+Alt+G", () => send("toggle"))) failed.push("CommandOrControl+Alt+G");
  return { ok: failed.length === 0, failed };
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media" || permission === "speaker-selection");

  ipcMain.handle("mic:status", () => mic.status());
  ipcMain.handle("mic:create", () => mic.create());
  ipcMain.handle("hotkeys:set", (_e, on) => registerHotkeys(on));
  ipcMain.on("tray:state", (_e, s) => {
    trayState = s;
    refreshTray();
  });
  ipcMain.on("keep-running", (_e, on) => (keepRunning = !!on));
  ipcMain.on("open-external", (_e, url) => /^https:/.test(url) && shell.openExternal(url));

  createWindow();
  try {
    buildTray();
  } catch {
    tray = null; // some Linux desktops have no tray; closing the window then quits
  }
  app.on("activate", show);
});

// A logout or `kill` should still remove the virtual microphone.
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => ((quitting = true), app.quit()));

app.on("before-quit", () => {
  quitting = true;
  globalShortcut.unregisterAll();
  mic.destroy();
});
app.on("window-all-closed", () => {
  if (!tray || !keepRunning) app.quit();
});
