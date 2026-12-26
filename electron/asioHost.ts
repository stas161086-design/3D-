import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";

let playChild: ChildProcess | null = null;
let recordChild: ChildProcess | null = null;
let playDir = "";
let recordDir = "";

function hostBinary(): string {
  const name = process.platform === "win32" ? "argon-asio-host.exe" : "argon-asio-host";
  if (app.isPackaged) return path.join(process.resourcesPath, name);
  if (process.platform === "win32") return path.join(__dirname, "../native/bin/win/argon-asio-host.exe");
  return path.join(__dirname, "../native/bin/argon-asio-host");
}

export function asioHostAvailable(): boolean {
  return existsSync(hostBinary());
}

function runHost(args: string[]): Promise<string> {
  const binary = hostBinary();
  if (!existsSync(binary)) return Promise.reject(new Error("ASIO host is missing"));
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `ASIO host exited with ${code}`));
    });
  });
}

export async function asioList(): Promise<string> {
  return runHost(["list"]);
}

export async function asioPanel(driver: string): Promise<string> {
  return runHost(["panel", "--driver", driver]);
}

export async function asioPlay(payload: { driver: string; wav: Uint8Array; start: number; loop: boolean }): Promise<string> {
  await asioStop();
  playDir = await mkdtemp(path.join(os.tmpdir(), "argon-asio-play-"));
  const wav = path.join(playDir, "mix.wav");
  const stopFile = path.join(playDir, "stop");
  await writeFile(wav, Buffer.from(payload.wav));
  const args = ["play", "--wav", wav, "--start", String(payload.start), "--stop-file", stopFile];
  if (payload.driver) args.push("--driver", payload.driver);
  if (payload.loop) args.push("--loop");
  const binary = hostBinary();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    playChild = child;
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      playChild = null;
      const dir = playDir;
      playDir = "";
      void rm(dir, { recursive: true, force: true });
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `ASIO play exited with ${code}`));
    });
  });
}

export async function asioStop(): Promise<void> {
  if (!playChild || !playDir) return;
  await writeFile(path.join(playDir, "stop"), "stop");
  const child = playChild;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 1500);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export async function asioRecordStart(driver: string): Promise<void> {
  await asioRecordStop().catch(() => undefined);
  recordDir = await mkdtemp(path.join(os.tmpdir(), "argon-asio-rec-"));
  const out = path.join(recordDir, "take.wav");
  const stopFile = path.join(recordDir, "stop");
  const args = ["record", "--out", out, "--stop-file", stopFile];
  if (driver) args.push("--driver", driver);
  const binary = hostBinary();
  if (!existsSync(binary)) throw new Error("ASIO host is missing");
  recordChild = spawn(binary, args, { windowsHide: true });
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (recordChild.exitCode != null) {
    const code = recordChild.exitCode;
    recordChild = null;
    throw new Error(`ASIO record exited with ${code}`);
  }
}

export async function asioRecordStop(): Promise<Uint8Array> {
  if (!recordChild || !recordDir) return new Uint8Array();
  const dir = recordDir;
  const child = recordChild;
  await writeFile(path.join(dir, "stop"), "stop");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("ASIO record did not stop"));
    }, 4000);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  recordChild = null;
  recordDir = "";
  const bytes = new Uint8Array(await readFile(path.join(dir, "take.wav")));
  await rm(dir, { recursive: true, force: true });
  return bytes;
}
