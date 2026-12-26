import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { asioHostAvailable, asioList, asioPanel, asioPlay, asioRecordStart, asioRecordStop, asioStop } from "./asioHost";
import { scanVst, vstEditor, vstHostAvailable, vstParams, vstProcess, vstRender } from "./vstHost";

const isDev = !app.isPackaged;

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: "#101216",
    title: "Argon Studio",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (isDev && process.env.VITE_DEV_SERVER) {
    void win.loadURL(process.env.VITE_DEV_SERVER);
  } else {
    void win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(() => {
  ipcMain.handle("save-project", async (_event, name: string, json: string) => {
    const result = await dialog.showSaveDialog({
      defaultPath: `${name || "project"}.argon.json`,
      filters: [{ name: "Argon Project", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, json, "utf8");
    return true;
  });

  ipcMain.handle("open-project", async () => {
    const result = await dialog.showOpenDialog({
      filters: [{ name: "Argon Project", extensions: ["json"] }],
      properties: ["openFile"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return readFile(result.filePaths[0], "utf8");
  });

  ipcMain.handle("pick-file", async (_event, accept: string) => {
    const extensions = accept.includes("mid") ? ["wav", "mid", "midi"] : ["wav"];
    const result = await dialog.showOpenDialog({
      filters: [{ name: "Media", extensions }],
      properties: ["openFile"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const filePath = result.filePaths[0];
    const bytes = await readFile(filePath);
    return { name: path.basename(filePath), bytes: Uint8Array.from(bytes) };
  });

  ipcMain.handle("vst-available", async () => vstHostAvailable());
  ipcMain.handle("vst-scan", async (_event, extra: string[] = []) => scanVst(extra));
  ipcMain.handle("vst-params", async (_event, payload: { path: string; classId: string }) => vstParams(payload));
  ipcMain.handle("vst-process", async (_event, payload: { path: string; classId: string; params: Record<string, number>; wav: Uint8Array }) => vstProcess(payload));
  ipcMain.handle("vst-render", async (_event, payload: { path: string; classId: string; params: Record<string, number>; notes: string; seconds: number; sampleRate: number }) => vstRender(payload));
  ipcMain.handle("vst-editor", async (_event, payload: { path: string; classId: string; name: string; params: Record<string, number> }) => vstEditor(payload));
  ipcMain.handle("asio-available", async () => asioHostAvailable());
  ipcMain.handle("asio-list", async () => asioList());
  ipcMain.handle("asio-panel", async (_event, driver: string) => asioPanel(driver));
  ipcMain.handle("asio-play", async (_event, payload: { driver: string; wav: Uint8Array; start: number; loop: boolean }) => asioPlay(payload));
  ipcMain.handle("asio-stop", async () => asioStop());
  ipcMain.handle("asio-record-start", async (_event, driver: string) => asioRecordStart(driver));
  ipcMain.handle("asio-record-stop", async () => asioRecordStop());

  ipcMain.handle("save-bytes", async (_event, name: string, bytes: Uint8Array) => {
    const ext = path.extname(name).replace(".", "") || "wav";
    const result = await dialog.showSaveDialog({
      defaultPath: name,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, Buffer.from(bytes));
    return true;
  });

  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
