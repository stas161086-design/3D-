import { describe, expect, it } from "vitest";
import { renderDrum, renderTone } from "../src/engine/tones";
import { generateBassPart, generateChordPart } from "../src/shared/partGen";
import { INSTRUMENT_PRESETS } from "../src/shared/presets";
import type { InstrumentKind } from "../src/shared/types";

const tone = { mode: 0, color: 0.5, motion: 0.3 };

function peak(samples: Float32Array): number {
  return samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
}

describe("instruments", () => {
  it("renders every built-in tone instrument", () => {
    const kinds = [...new Set(INSTRUMENT_PRESETS.map((preset) => preset.instrument))]
      .filter((kind): kind is InstrumentKind => kind !== "synth" && kind !== "drums" && kind !== "sampler" && kind !== "external" && kind !== "kit" && kind !== "pads" && kind !== "drumsynth" && kind !== "beatbox");
    expect(kinds.length).toBeGreaterThan(12);
    for (const kind of kinds) {
      const sample = kind === "grain" ? Float32Array.from({ length: 2048 }, (_, index) => Math.sin(index / 8) * 0.4) : undefined;
      const rendered = renderTone(kind, 60, 110, 0.25, 22050, tone, sample);
      expect(peak(rendered), kind).toBeGreaterThan(0.02);
    }
  });

  it("renders distinct drum machines", () => {
    const kinds = ["kit", "pads", "drumsynth", "beatbox"] as const;
    const kicks = kinds.map((kind) => renderDrum(kind, 36, 110, 22050, tone));
    for (const [index, samples] of kicks.entries()) {
      expect(peak(samples), kinds[index]).toBeGreaterThan(0.02);
      expect(peak(renderDrum(kinds[index], 38, 110, 22050, tone)), kinds[index]).toBeGreaterThan(0.02);
      expect(peak(renderDrum(kinds[index], 42, 110, 22050, tone)), kinds[index]).toBeGreaterThan(0.02);
    }
    expect(kicks[3].length).toBeGreaterThan(kicks[1].length);
  });

  it("writes bass and chord parts", () => {
    expect(generateBassPart(4).length).toBe(16);
    expect(generateChordPart(4).length).toBe(12);
  });
});
