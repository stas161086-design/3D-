import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";

export interface VstParamPayload {
  path: string;
  classId: string;
}

export interface VstProcessPayload extends VstParamPayload {
  params: Record<string, number>;
  wav: Uint8Array;
}

export interface VstRenderPayload extends VstParamPayload {
  params: Record<string, number>;
  notes: string;
  seconds: number;
  sampleRate: number;
}

function hostBinary(): string {
  const name = process.platform === "win32" ? "argon-vst-host.exe" : "argon-vst-host";
  if (app.isPackaged) return path.join(process.resourcesPath, name);
  if (process.platform === "win32") return path.join(__dirname, "../native/bin/win/argon-vst-host.exe");
  return path.join(__dirname, "../native/bin/argon-vst-host");
}

export function vstHostAvailable(): boolean {
  return existsSync(hostBinary());
}

function paramArg(params: Record<string, number>): string {
  return Object.entries(params).map(([id, value]) => `${id}=${value}`).join(",");
}

function runHost(args: string[]): Promise<string> {
  const binary = hostBinary();
  if (!existsSync(binary)) return Promise.reject(new Error("VST3 host is missing"));
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `VST3 host exited with ${code}`));
    });
  });
}

export async function scanVst(extra: string[] = []): Promise<string> {
  return runHost(["scan", ...extra]);
}

export async function vstParams(payload: VstParamPayload): Promise<string> {
  return runHost(["params", "--plugin", payload.path, "--class", payload.classId]);
}

export async function vstEditor(payload: VstParamPayload & { name: string; params: Record<string, number> }): Promise<string> {
  return runHost([
    "editor",
    "--plugin", payload.path,
    "--class", payload.classId,
    "--name", payload.name,
    "--params", paramArg(payload.params),
  ]);
}

async function withTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "argon-vst-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function vstProcess(payload: VstProcessPayload): Promise<Uint8Array> {
  return withTemp(async (dir) => {
    const input = path.join(dir, "in.wav");
    const output = path.join(dir, "out.wav");
    await writeFile(input, Buffer.from(payload.wav));
    await runHost([
      "process",
      "--plugin", payload.path,
      "--class", payload.classId,
      "--in", input,
      "--out", output,
      "--params", paramArg(payload.params),
    ]);
    return new Uint8Array(await readFile(output));
  });
}

export async function vstRender(payload: VstRenderPayload): Promise<Uint8Array> {
  return withTemp(async (dir) => {
    const notes = path.join(dir, "notes.txt");
    const output = path.join(dir, "out.wav");
    await writeFile(notes, payload.notes, "utf8");
    await runHost([
      "render",
      "--plugin", payload.path,
      "--class", payload.classId,
      "--notes", notes,
      "--seconds", String(payload.seconds),
      "--rate", String(payload.sampleRate),
      "--out", output,
      "--params", paramArg(payload.params),
    ]);
    return new Uint8Array(await readFile(output));
  });
}
