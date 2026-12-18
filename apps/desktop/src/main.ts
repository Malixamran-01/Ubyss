import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, shell, Tray, type MenuItemConstructorOptions } from "electron";
import { bridgeHome, loadDevice, loadTargets, pair, runBridge, type BridgeState } from "@ubyss/bridge";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { healthy, LOCAL_URL, LocalServer, type ServerState } from "./server";

/**
 * Ubyss for the desktop. It lives in the system tray like a chat app: it starts when you sign in (hidden),
 * opens Ubyss in its own window, and keeps running when the window is closed. It also runs the Local Bridge,
 * so tasks can use the tools on this computer (Claude Code, Codex on your own plan) without a terminal open.
 */

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, "..");
const repoRoot = join(appRoot, "../..");
const asset = (name: string) => join(appRoot, "assets", name);

// Settings, logs and the window's sign-in live in %APPDATA%/Ubyss (or the platform's equivalent).
app.setName("Ubyss");

// ------------------------------------------------------------------ settings

interface Settings {
  /** A Ubyss somewhere else (https, or http on this computer). Empty: Ubyss on this computer. */
  server: string;
  startAtLogin: boolean;
  runBridge: boolean;
  /** The note that Ubyss keeps running in the tray was shown once. */
  toldAboutTray: boolean;
}
const DEFAULTS: Settings = { server: "", startAtLogin: true, runBridge: true, toldAboutTray: false };
const settingsFile = () => join(app.getPath("userData"), "settings.json");
let settings: Settings = DEFAULTS;
function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(readFileSync(settingsFile(), "utf8")) as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSettings(next: Partial<Settings>) {
  settings = { ...settings, ...next };
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

// ------------------------------------------------------------------- state

let tray: Tray | null = null;
let win: BrowserWindow | null = null;
let chooser: BrowserWindow | null = null;
let quitting = false;
let server: ServerState = { kind: "starting", url: LOCAL_URL };
let bridge: { state: BridgeState | "off" | "unpaired" | "stopped"; detail?: string } = { state: "off" };
let bridgeStop: AbortController | null = null;
let pairing = false;
let local: LocalServer;

const serverUrl = () => (settings.server || LOCAL_URL).replace(/\/+$/, "");

// ------------------------------------------------------------------ window

const APP_ID = "app.ubyss.desktop";

/**
 * Windows names a notification after the app ID's Start-menu shortcut. Run from the repo there is none, so it
 * falls back to electron.exe and says "Electron". Registering the ID's name and icon for this user fixes that.
 */
function registerAppId() {
  if (process.platform !== "win32") return;
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${APP_ID}`;
  // Full path: a PATH without System32 must not stop it.
  const reg = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  try {
    execFileSync(reg, ["add", key, "/v", "DisplayName", "/t", "REG_SZ", "/d", "Ubyss", "/f"], { stdio: "ignore", windowsHide: true });
    execFileSync(reg, ["add", key, "/v", "IconUri", "/t", "REG_SZ", "/d", asset("icon.png"), "/f"], { stdio: "ignore", windowsHide: true });
  } catch {
    /* notifications still work, under Electron's name */
  }
}

function windowIcon() {
  return nativeImage.createFromPath(asset("icon.png"));
}

/** The height of the bar Ubyss draws in place of the system title bar (it matches the web app's --bar-h). */
const BAR_HEIGHT = 36;

ipcMain.on("page:reload", () => win?.webContents.reload());
ipcMain.on("page:zoom", (_e, step: unknown) => {
  const contents = win?.webContents;
  if (!contents) return;
  contents.setZoomLevel(step === 0 ? 0 : Math.max(-3, Math.min(4, contents.getZoomLevel() + (step === 1 ? 0.5 : -0.5))));
});
ipcMain.on("app:quit", () => void quit());

function openWindow(path = "") {
  if (server.kind === "unreachable") return openChooser();
  if (!win) {
    const mac = process.platform === "darwin";
    win = new BrowserWindow({
      width: 1320,
      height: 860,
      minWidth: 420,
      minHeight: 520,
      show: false,
      backgroundColor: "#070708",
      title: "Ubyss",
      icon: windowIcon(),
      // No system title bar: Ubyss draws its own, like Claude's and Discord's, and Windows and Linux keep their
      // window buttons on top of it in the bar's colours. On a Mac the traffic lights sit in the bar instead.
      titleBarStyle: "hidden",
      ...(mac ? { trafficLightPosition: { x: 14, y: 11 } } : { titleBarOverlay: { color: "#070708", symbolColor: "#A1A1A6", height: BAR_HEIGHT } }),
      webPreferences: { preload: join(here, "page-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.removeMenu();
    const contents = win.webContents;
    // Alt+Left and Alt+Right go back and forward, Ctrl+R reloads, as in a browser.
    contents.on("before-input-event", (e, input) => {
      if (input.type !== "keyDown") return;
      if (input.alt && !input.control && !input.meta && input.key === "ArrowLeft") contents.navigationHistory.goBack();
      else if (input.alt && !input.control && !input.meta && input.key === "ArrowRight") contents.navigationHistory.goForward();
      else if ((input.control || input.meta) && !input.alt && input.key.toLowerCase() === "r") contents.reload();
      else return;
      e.preventDefault();
    });
    // Links to other sites open in the browser; Ubyss's own pages stay here.
    contents.setWindowOpenHandler(({ url }) => {
      if (new URL(url).origin === new URL(serverUrl()).origin) {
        void contents.loadURL(url);
        return { action: "deny" };
      }
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (e, url) => {
      if (new URL(url).origin !== new URL(serverUrl()).origin) {
        e.preventDefault();
        if (/^https?:/.test(url)) void shell.openExternal(url);
      }
    });
    // Closing the window keeps Ubyss in the tray, like a chat app; Quit is in the tray's menu and the bar's.
    win.on("close", (e) => {
      if (quitting) return;
      e.preventDefault();
      win?.hide();
      if (!settings.toldAboutTray && Notification.isSupported()) {
        new Notification({ title: "Ubyss is still running", body: "It stays in the tray so tasks and the bridge keep going. Quit it from the tray's menu.", icon: windowIcon() }).show();
        saveSettings({ toldAboutTray: true });
      }
    });
    win.on("closed", () => (win = null));
    win.once("ready-to-show", () => win?.show());
    void win.loadURL(serverUrl() + path);
    return;
  }
  if (path) void win.loadURL(serverUrl() + path);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** The small window for choosing which Ubyss to use. */
function openChooser() {
  if (chooser) return chooser.focus();
  chooser = new BrowserWindow({
    width: 460,
    height: 420,
    resizable: false,
    maximizable: false,
    minimizable: false,
    backgroundColor: "#0B0B0C",
    title: "Choose a Ubyss server",
    icon: windowIcon(),
    autoHideMenuBar: true,
    webPreferences: { preload: join(here, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  chooser.removeMenu();
  chooser.on("closed", () => (chooser = null));
  void chooser.loadFile(asset("connect.html"));
}

ipcMain.handle("desktop:state", () => ({
  server: settings.server,
  localUrl: LOCAL_URL,
  canRunHere: local.available,
  problem: server.kind === "unreachable" ? server.detail : null,
}));
ipcMain.handle("desktop:use-server", async (_e, raw: unknown) => {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`);
    } catch {
      return { ok: false, error: "That is not a web address" };
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !loopback) return { ok: false, error: "Use https, or http only for a server on this computer" };
    if (!(await healthy(url.origin, 5_000))) return { ok: false, error: `No Ubyss answers at ${url.origin}` };
    saveSettings({ server: url.origin });
  } else {
    saveSettings({ server: "" });
  }
  chooser?.close();
  win?.destroy();
  win = null;
  await connect();
  openWindow();
  return { ok: true };
});

// ---------------------------------------------------------------- server

async function connect() {
  const set = (s: ServerState) => {
    server = s;
    refreshTray();
  };
  if (settings.server) {
    set({ kind: "starting", url: settings.server });
    set((await healthy(settings.server, 5_000)) ? { kind: "ready", url: settings.server, own: false } : { kind: "unreachable", url: settings.server, detail: `No Ubyss answers at ${settings.server}` });
    return;
  }
  await local.ensure(set);
}

// ---------------------------------------------------------------- bridge

function startBridge() {
  bridgeStop?.abort();
  bridgeStop = null;
  if (!settings.runBridge) {
    bridge = { state: "off" };
    return refreshTray();
  }
  if (!loadDevice()) {
    bridge = { state: "unpaired" };
    return refreshTray();
  }
  const stop = new AbortController();
  bridgeStop = stop;
  bridge = { state: "connecting" };
  refreshTray();
  void runBridge({
    signal: stop.signal,
    log: (line) => console.log(`[bridge] ${line}`),
    onState: (state) => {
      if (bridgeStop !== stop) return;
      bridge = { state };
      refreshTray();
    },
  }).catch((err: unknown) => {
    if (bridgeStop !== stop) return;
    bridge = { state: "stopped", detail: err instanceof Error ? err.message : String(err) };
    refreshTray();
  });
}

/**
 * Pair this computer with the Ubyss in the window: the code is filled in on Settings > Devices, the person
 * presses Pair there, and confirms here who claimed it. The device key is made and kept on this computer.
 */
async function pairThisComputer() {
  if (pairing) return;
  if (server.kind !== "ready") return openChooser();
  pairing = true;
  refreshTray();
  try {
    await pair(serverUrl(), hostname(), {
      showCode: (code) => openWindow(`/settings?pair=${encodeURIComponent(code)}`),
      confirm: async (who) => {
        const { response } = await dialog.showMessageBox({
          type: "question",
          title: "Pair this computer",
          message: `Let ${who.name} use this computer's tools?`,
          detail: `${who.name} <${who.email}> in "${who.org}" entered the code. Tasks they start can use the targets added on this computer, and nothing else on it.`,
          buttons: ["Allow", "Don't allow"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        return response === 0;
      },
    });
    saveSettings({ runBridge: true });
    startBridge();
    if (Notification.isSupported()) new Notification({ title: "Computer paired", body: "Add a target, such as your Claude or Codex plan, to let tasks use it.", icon: windowIcon() }).show();
  } catch (err) {
    void dialog.showMessageBox({ type: "info", title: "Pairing stopped", message: "This computer was not paired", detail: err instanceof Error ? err.message : String(err), noLink: true });
  } finally {
    pairing = false;
    refreshTray();
  }
}

// ------------------------------------------------------------------- tray

function serverLine(): string {
  if (server.kind === "starting") return "Ubyss: starting…";
  if (server.kind === "unreachable") return "Ubyss: can't be reached";
  return server.url === LOCAL_URL ? "Ubyss: running on this computer" : `Ubyss: ${new URL(server.url).host}`;
}

function bridgeLine(): string {
  const device = loadDevice();
  switch (bridge.state) {
    case "connected":
      return `Bridge: connected as ${device?.name ?? hostname()}`;
    case "connecting":
      return "Bridge: connecting…";
    case "retrying":
      return "Bridge: reconnecting…";
    case "unpaired":
      return "Bridge: this computer isn't paired";
    case "stopped":
      return "Bridge: stopped";
    default:
      return "Bridge: off";
  }
}

function setLoginItem(on: boolean) {
  // In development Electron runs this folder; a built app runs itself. Either way it starts hidden in the tray.
  const args = app.isPackaged ? ["--hidden"] : [appRoot, "--hidden"];
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args });
}

function refreshTray() {
  if (!tray) return;
  const paired = !!loadDevice();
  const targets = paired ? loadTargets().length : 0;
  const items: MenuItemConstructorOptions[] = [
    { label: "Open Ubyss", click: () => openWindow(), enabled: server.kind !== "starting" },
    { type: "separator" },
    { label: serverLine(), enabled: false },
    { label: bridgeLine(), enabled: false },
    ...(bridge.state === "stopped" && bridge.detail ? [{ label: `  ${bridge.detail.slice(0, 80)}`, enabled: false }] : []),
    ...(paired ? [{ label: `  ${targets} target${targets === 1 ? "" : "s"} on this computer`, enabled: false }] : []),
    { type: "separator" },
    paired
      ? { label: "Open the bridge folder", click: () => void shell.openPath(bridgeHome()) }
      : { label: pairing ? "Pairing…" : "Pair this computer…", enabled: !pairing, click: () => void pairThisComputer() },
    {
      label: "Run the bridge",
      type: "checkbox",
      checked: settings.runBridge,
      click: (item) => {
        saveSettings({ runBridge: item.checked });
        startBridge();
      },
    },
    { label: "Choose a server…", click: () => openChooser() },
    {
      label: "Start Ubyss when I sign in",
      type: "checkbox",
      checked: settings.startAtLogin,
      click: (item) => {
        saveSettings({ startAtLogin: item.checked });
        setLoginItem(item.checked);
      },
    },
    { type: "separator" },
    { label: "Quit Ubyss", click: () => void quit() },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(`Ubyss\n${serverLine().replace("Ubyss: ", "")}\n${bridgeLine()}`);
}

async function quit() {
  quitting = true;
  bridgeStop?.abort();
  tray?.destroy();
  win?.destroy();
  chooser?.destroy();
  await local.stop();
  app.exit(0);
}

// ------------------------------------------------------------------- start

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Opening Ubyss again while it runs shows the window rather than starting a second copy.
  app.on("second-instance", () => openWindow());
  app.on("window-all-closed", () => {
    /* stays in the tray */
  });
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("activate", () => openWindow());

  void app.whenReady().then(async () => {
    app.setAppUserModelId(APP_ID);
    registerAppId();
    settings = loadSettings();
    local = new LocalServer(repoRoot, join(app.getPath("userData"), "server.log"), process.execPath);
    // First run: start with the computer, like the chat apps in the tray. The setting can be turned off there.
    if (!existsSync(settingsFile())) saveSettings({});
    setLoginItem(settings.startAtLogin);

    const icon = nativeImage.createFromPath(asset("tray.png"));
    tray = new Tray(icon.isEmpty() ? windowIcon().resize({ width: 16, height: 16 }) : icon);
    tray.on("click", () => openWindow());
    tray.on("double-click", () => openWindow());
    refreshTray();

    startBridge();
    await connect();
    if (!process.argv.includes("--hidden")) openWindow();
  });
}
