import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("argonHost", {
  isElectron: true,
  saveProject: (name: string, json: string) => ipcRenderer.invoke("save-project", name, json),
  openProject: () => ipcRenderer.invoke("open-project"),
  pickFile: (accept: string) => ipcRenderer.invoke("pick-file", accept),
  saveBytes: (name: string, bytes: Uint8Array) => ipcRenderer.invoke("save-bytes", name, bytes),
  vstAvailable: () => ipcRenderer.invoke("vst-available"),
  vstScan: (extra: string[] = []) => ipcRenderer.invoke("vst-scan", extra),
  vstParams: (payload: { path: string; classId: string }) => ipcRenderer.invoke("vst-params", payload),
  vstProcess: (payload: { path: string; classId: string; params: Record<string, number>; wav: Uint8Array }) => ipcRenderer.invoke("vst-process", payload),
  vstRender: (payload: { path: string; classId: string; params: Record<string, number>; notes: string; seconds: number; sampleRate: number }) => ipcRenderer.invoke("vst-render", payload),
});
