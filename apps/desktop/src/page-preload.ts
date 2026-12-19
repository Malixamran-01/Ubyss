import { contextBridge, ipcRenderer } from "electron";

// What Ubyss's own page may ask of the desktop app. Ubyss draws the title bar itself when this is there
// (apps/web/src/shell/DesktopBar.tsx); nothing else of the computer is reachable from the page.
contextBridge.exposeInMainWorld("ubyssDesktop", {
  platform: process.platform,
  reload: () => ipcRenderer.send("page:reload"),
  zoom: (step: -1 | 0 | 1) => ipcRenderer.send("page:zoom", step),
  quit: () => ipcRenderer.send("app:quit"),
  // The app asks its questions (pairing) in Ubyss's own dialog, so they look like the rest of Ubyss.
  onAsk: (handler: (ask: { id: number; title: string; body?: string; confirm: string; cancel?: string; danger?: boolean; only?: boolean; careful?: boolean }) => void) => {
    const listener = (_e: unknown, ask: Parameters<typeof handler>[0]) => handler(ask);
    ipcRenderer.on("desktop:ask", listener);
    ipcRenderer.send("desktop:asks-ready", true);
    return () => {
      ipcRenderer.removeListener("desktop:ask", listener);
      ipcRenderer.send("desktop:asks-ready", false);
    };
  },
  answer: (id: number, ok: boolean) => ipcRenderer.send("desktop:answer", id, ok),
});
