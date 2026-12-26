export interface ArgonHost {
  isElectron: boolean;
  saveProject(name: string, json: string): Promise<boolean>;
  openProject(): Promise<string | null>;
  pickFile(accept: string): Promise<{ name: string; bytes: Uint8Array } | null>;
  saveBytes(name: string, bytes: Uint8Array, mime: string): Promise<boolean>;
  vstAvailable(): Promise<boolean>;
  vstScan(extra?: string[]): Promise<string>;
  vstParams(payload: { path: string; classId: string }): Promise<string>;
  vstProcess(payload: { path: string; classId: string; params: Record<string, number>; wav: Uint8Array }): Promise<Uint8Array>;
  vstRender(payload: { path: string; classId: string; params: Record<string, number>; notes: string; seconds: number; sampleRate: number }): Promise<Uint8Array>;
  vstEditor(payload: { path: string; classId: string; name: string; params: Record<string, number> }): Promise<string>;
  asioAvailable(): Promise<boolean>;
  asioList(): Promise<string>;
  asioPanel(driver: string): Promise<string>;
  asioPlay(payload: { driver: string; wav: Uint8Array; start: number; loop: boolean }): Promise<string>;
  asioStop(): Promise<void>;
  asioRecordStart(driver: string): Promise<void>;
  asioRecordStop(): Promise<Uint8Array>;
}

declare global {
  interface Window {
    argonHost?: ArgonHost;
  }
}

function download(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function pickBrowser(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export const host: ArgonHost = window.argonHost ?? {
  isElectron: false,
  async saveProject(name, json) {
    download(`${name || "project"}.argon.json`, new Blob([json], { type: "application/json" }));
    return true;
  },
  async openProject() {
    const file = await pickBrowser(".json,.argon.json,application/json");
    return file ? file.text() : null;
  },
  async pickFile(accept) {
    const file = await pickBrowser(accept);
    if (!file) return null;
    return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  },
  async saveBytes(name, bytes, mime) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    download(name, new Blob([copy], { type: mime }));
    return true;
  },
  async vstAvailable() { return false; },
  async vstScan() { return "[]"; },
  async vstParams() { return "[]"; },
  async vstProcess() { throw new Error("VST3 host is available in the Windows app"); },
  async vstRender() { throw new Error("VST3 host is available in the Windows app"); },
  async vstEditor() { throw new Error("VST3 host is available in the Windows app"); },
  async asioAvailable() { return false; },
  async asioList() { return "[]"; },
  async asioPanel() { throw new Error("ASIO is available in the Windows app"); },
  async asioPlay() { throw new Error("ASIO is available in the Windows app"); },
  async asioStop() { return; },
  async asioRecordStart() { throw new Error("ASIO is available in the Windows app"); },
  async asioRecordStop() { return new Uint8Array(); },
};
