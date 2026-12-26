import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("argonHost", {
  isElectron: true,
  saveProject: (name: string, json: string) => ipcRenderer.invoke("save-project", name, json),
  openProject: () => ipcRenderer.invoke("open-project"),
  pickFile: (accept: string) => ipcRenderer.invoke("pick-file", accept),
  saveBytes: (name: string, bytes: Uint8Array) => ipcRenderer.invoke("save-bytes", name, bytes),
});
