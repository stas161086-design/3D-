import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav } from "../src/shared/wav";

const host = path.resolve("native/bin/argon-asio-host");

function run(args: string[]): string {
  const result = spawnSync(host, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `host exited ${result.status}`);
  return result.stdout;
}

describe("asio host", () => {
  it("lists the sample driver, plays a tone into output buffers, and records inputs", () => {
    if (!existsSync(host)) return;
    const listed = JSON.parse(run(["list"])) as { name: string }[];
    expect(listed.some((item) => item.name === "Sample ASIO")).toBe(true);
    const info = JSON.parse(run(["info"])) as { inputs: number; outputs: number; sampleRate: number };
    expect(info.outputs).toBeGreaterThan(0);
    expect(info.sampleRate).toBe(44100);

    const dir = mkdtempSync(path.join(os.tmpdir(), "argon-asio-test-"));
    const tone = path.join(dir, "tone.wav");
    const dump = path.join(dir, "dump.wav");
    const recorded = path.join(dir, "rec.wav");
    const frames = 22050;
    const left = new Float32Array(frames);
    for (let i = 0; i < frames; i++) left[i] = Math.sin((2 * Math.PI * 440 * i) / 44100) * 0.5;
    writeFileSync(tone, encodeWav({ sampleRate: 44100, channels: 2, samples: [left, left.slice()] }));

    const played = JSON.parse(run(["play", "--wav", tone, "--dump", dump])) as { peak: number; frames: number };
    expect(played.peak).toBeGreaterThan(0.4);
    const pcm = decodeWav(new Uint8Array(readFileSync(dump)));
    let err = 0;
    for (let i = 0; i < 2000; i++) err += Math.abs(pcm.samples[0][i] - left[i]);
    expect(err / 2000).toBeLessThan(0.01);

    const take = JSON.parse(run(["record", "--seconds", "0.25", "--out", recorded])) as { frames: number; peak: number };
    expect(take.frames).toBeGreaterThan(8000);
    expect(take.peak).toBeGreaterThan(0.2);
  });
});
