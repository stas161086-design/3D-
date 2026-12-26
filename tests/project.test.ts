import { describe, expect, it } from "vitest";
import { encodeMidi, parseMidi } from "../src/shared/midiFile";
import { createDemoProject, parseProject, serializeProject } from "../src/shared/project";
import { GRID, quantizeNotes } from "../src/shared/quantize";
import { formatPosition, quantizeTicks } from "../src/shared/time";
import { decodeWav, encodeWav } from "../src/shared/wav";
import { generateDrumPart } from "../src/shared/drumGen";

describe("project", () => {
  it("round-trips a demo project", () => {
    const project = createDemoProject();
    const restored = parseProject(serializeProject(project));
    expect(restored.tracks).toHaveLength(3);
    expect(restored.tracks[0].regions[0].notes.length).toBeGreaterThan(8);
  });

  it("keeps a VST3 assignment and fills it in for older projects", () => {
    const project = createDemoProject();
    project.tracks[1].vst = {
      path: "C:\\\\Program Files\\\\Common Files\\\\VST3\\\\Example.vst3",
      classId: "ABC",
      name: "Example",
      vendor: "Test",
      instrument: true,
      params: { "100": 0.25 },
    };
    const restored = parseProject(serializeProject(project));
    expect(restored.tracks[1].vst?.name).toBe("Example");
    expect(restored.tracks[1].vst?.params["100"]).toBe(0.25);

    const legacy = JSON.parse(serializeProject(createDemoProject())) as { tracks: { vst?: unknown; tone?: unknown; sampleMode?: unknown }[] };
    for (const track of legacy.tracks) {
      delete track.vst;
      delete track.tone;
      delete track.sampleMode;
    }
    const restoredLegacy = parseProject(JSON.stringify(legacy));
    expect(restoredLegacy.tracks[0].vst).toBeNull();
    expect(restoredLegacy.tracks[0].sampleMode).toBe("keys");
    expect(restoredLegacy.tracks[0].tone.color).toBe(0.5);
  });
});

describe("time and quantize", () => {
  it("formats the start position", () => {
    expect(formatPosition(0)).toBe("1.1.000");
  });

  it("snaps notes to a sixteenth grid", () => {
    expect(quantizeTicks(130, GRID.sixteenth)).toBe(120);
    const notes = quantizeNotes([{ id: "n", pitch: 60, start: 130, length: 100, velocity: 90 }], GRID.sixteenth);
    expect(notes[0].start).toBe(120);
  });
});

describe("wav", () => {
  it("encodes and decodes stereo pcm", () => {
    const left = new Float32Array([0, 0.5, -0.5, 0.25]);
    const right = new Float32Array([0.1, -0.1, 0.2, -0.2]);
    const bytes = encodeWav({ sampleRate: 44100, channels: 2, samples: [left, right] });
    const decoded = decodeWav(bytes);
    expect(decoded.sampleRate).toBe(44100);
    expect(decoded.channels).toBe(2);
    expect(decoded.samples[0][1]).toBeGreaterThan(0.4);
  });
});

describe("midi", () => {
  it("writes and reads notes", () => {
    const bytes = encodeMidi([{ id: "n", pitch: 64, start: 0, length: 480, velocity: 100 }], 120);
    const parsed = parseMidi(bytes);
    expect(parsed.tempo).toBe(120);
    expect(parsed.notes[0].pitch).toBe(64);
    expect(parsed.notes[0].length).toBe(480);
  });
});

describe("drums", () => {
  it("generates a four bar part", () => {
    const notes = generateDrumPart({ style: "pop", complexity: 0.5, loudness: 0.8, bars: 4 });
    expect(notes.length).toBeGreaterThan(16);
    expect(notes.some((note) => note.pitch === 36)).toBe(true);
  });
});
