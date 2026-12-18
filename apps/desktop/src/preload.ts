import { contextBridge, ipcRenderer } from "electron";

// The server chooser's only way to talk to the app: read where it stands, and pick a server.
contextBridge.exposeInMainWorld("ubyssDesktop", {
  state: () => ipcRenderer.invoke("desktop:state"),
  useServer: (url: string) => ipcRenderer.invoke("desktop:use-server", url),
});
