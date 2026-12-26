import { describe, expect, it } from "vitest";
import { cycleWindows, displayTick, linearTick } from "../src/core/clock";
import { graphKey, mixNeedsRebuild } from "../src/core/mixPlan";
import { normalizeEngineSettings } from "../src/core/settings";
import { StudioCore } from "../src/core/studioCore";
import { voicesToSteal } from "../src/core/voicePool";
import { createDemoProject, parseProject, serializeProject } from "../src/shared/project";
import { PPQ } from "../src/shared/time";

describe("studio core", () => {
  it("keeps engine settings on older projects", () => {
    const legacy = JSON.parse(serializeProject(createDemoProject())) as { engine?: unknown };
    delete legacy.engine;
    const restored = parseProject(JSON.stringify(legacy));
    expect(restored.engine.sampleRate).toBe(44100);
    expect(restored.engine.polyphony).toBe(32);
  });

  it("does not rebuild the mix when only a fader moves", () => {
    const project = createDemoProject();
    const key = graphKey(project);
    project.tracks[0].volume = 0.2;
    project.tracks[1].pan = -0.4;
    project.master.volume = 0.5;
    expect(mixNeedsRebuild(key, project)).toBe(false);
    project.tracks[0].inserts.push({ id: "fx1", type: "eq", enabled: true, params: {} });
    expect(mixNeedsRebuild(key, project)).toBe(true);
    const rateKey = graphKey(project);
    project.engine.sampleRate = 48000;
    expect(mixNeedsRebuild(rateKey, project)).toBe(false);
  });

  it("keeps scheduling across a cycle boundary", () => {
    const cycle = { enabled: true, start: 0, end: PPQ * 4 };
    const windows = cycleWindows(cycle, PPQ * 4 - 20, PPQ * 4 + 40);
    expect(windows).toHaveLength(2);
    expect(windows[0].end).toBe(PPQ * 4);
    expect(windows[1].start).toBe(0);
    expect(displayTick(PPQ * 4 + 10, cycle)).toBe(10);
    expect(linearTick(0, 1, 120)).toBe(PPQ * 2);
  });

  it("undoes a core edit", () => {
    const core = new StudioCore(createDemoProject());
    core.commit(() => { core.project.tempo = 90; });
    expect(core.undo()?.tempo).toBe(108);
    expect(core.redo()?.tempo).toBe(90);
  });

  it("steals only voices that overlap the new note", () => {
    const voices = [
      { handle: { stop() { /* noop */ } }, start: 0, end: 3 },
      { handle: { stop() { /* noop */ } }, start: 0, end: 1 },
      { handle: { stop() { /* noop */ } }, start: 0.2, end: 2 },
    ];
    expect(voicesToSteal(voices, 2, 0.4).map((voice) => voice.end)).toEqual([1, 2]);
    const sequence = [
      { handle: { stop() { /* noop */ } }, start: 0, end: 0.2 },
      { handle: { stop() { /* noop */ } }, start: 0.2, end: 0.4 },
      { handle: { stop() { /* noop */ } }, start: 0.4, end: 0.6 },
    ];
    expect(voicesToSteal(sequence, 2, 0.6)).toEqual([]);
    expect(normalizeEngineSettings({ sampleRate: 48000, polyphony: 100, lookaheadMs: 10 }).polyphony).toBe(64);
  });
});
