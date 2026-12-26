import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav } from "../src/shared/wav";

const host = path.resolve("native/bin/argon-vst-host");
const delay = "/home/ubuntu/.vst3/adelay.vst3";
const mda = "/home/ubuntu/.vst3/mda-vst3.vst3";

function run(args: string[]): string {
  const result = spawnSync(host, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `host exited ${result.status}`);
  return result.stdout;
}

describe("vst3 host", () => {
  it("scans, delays audio, and renders an instrument", () => {
    if (!existsSync(host) || !existsSync(delay) || !existsSync(mda)) return;
    const scanned = JSON.parse(run(["scan"])) as { name: string; classId: string; path: string; instrument: boolean }[];
    const adelay = scanned.find((item) => item.name === "ADelay");
    const dx10 = scanned.find((item) => item.name === "mda DX10");
    expect(adelay).toBeTruthy();
    expect(dx10?.instrument).toBe(true);

    const dir = mkdtempSync(path.join(os.tmpdir(), "argon-vst-test-"));
    const input = path.join(dir, "in.wav");
    const delayed = path.join(dir, "delay.wav");
    const rendered = path.join(dir, "dx10.wav");
    const notes = path.join(dir, "notes.txt");
    const frames = 44100;
    const left = new Float32Array(frames);
    left[0] = 0.8;
    writeFileSync(input, encodeWav({ sampleRate: 44100, channels: 2, samples: [left, left.slice()] }));
    run(["process", "--plugin", adelay!.path, "--class", adelay!.classId, "--in", input, "--out", delayed, "--params", "100=0.01"]);
    const pcm = decodeWav(new Uint8Array(readFileSync(delayed)));
    const first = pcm.samples[0].findIndex((sample) => Math.abs(sample) > 0.05);
    expect(first).toBeGreaterThan(400);
    expect(first).toBeLessThan(480);

    writeFileSync(notes, "0 22050 60 0.9\n");
    run(["render", "--plugin", dx10!.path, "--class", dx10!.classId, "--notes", notes, "--seconds", "1", "--rate", "44100", "--out", rendered]);
    const instrument = decodeWav(new Uint8Array(readFileSync(rendered)));
    const peak = instrument.samples[0].reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    expect(peak).toBeGreaterThan(0.05);
  });

  it("opens a plugin window and returns the edited parameters", () => {
    if (!existsSync(host) || !existsSync(delay)) return;
    const scanned = JSON.parse(run(["scan"])) as { name: string; classId: string; path: string }[];
    const adelay = scanned.find((item) => item.name === "ADelay");
    expect(adelay).toBeTruthy();
    const opened = JSON.parse(run([
      "editor",
      "--plugin", adelay!.path,
      "--class", adelay!.classId,
      "--name", "ADelay",
      "--params", "100=0.25",
      "--hold-ms", "400",
    ])) as { mode: string; params: { id: number; value: number }[] };
    expect(opened.mode === "generic" || opened.mode === "plugin").toBe(true);
    const delayParam = opened.params.find((param) => param.id === 100);
    expect(delayParam?.value).toBeCloseTo(0.25, 2);
  });
});
