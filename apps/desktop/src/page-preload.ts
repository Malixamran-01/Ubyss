import { contextBridge, ipcRenderer } from "electron";

// What Ubyss's own page may ask of the desktop app. Ubyss draws the title bar itself when this is there
// (apps/web/src/shell/DesktopBar.tsx); nothing else of the computer is reachable from the page.
contextBridge.exposeInMainWorld("ubyssDesktop", {
  platform: process.platform,
  reload: () => ipcRenderer.send("page:reload"),
  zoom: (step: -1 | 0 | 1) => ipcRenderer.send("page:zoom", step),
  quit: () => ipcRenderer.send("app:quit"),
});
