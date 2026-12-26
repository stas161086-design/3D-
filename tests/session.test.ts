import { describe, expect, it } from "vitest";
import { chordLabel, defaultProgression } from "../src/shared/chords";
import { expandMidiNotes } from "../src/shared/midiFx";
import { createNote } from "../src/shared/project";
import { generateSessionPart } from "../src/shared/sessionGen";

describe("session tools", () => {
  it("names the default chord progression", () => {
    expect(defaultProgression(4).map(chordLabel)).toEqual(["C", "G", "Am", "F"]);
  });

  it("follows chords with bass and keyboard players", () => {
    const chords = defaultProgression(4);
    const bass = generateSessionPart({ role: "bass", style: "pop", complexity: 0.6, intensity: 0.7, bars: 4, chords });
    const keys = generateSessionPart({ role: "keys", style: "pop", complexity: 0.2, intensity: 0.7, bars: 4, chords });
    expect(bass.length).toBeGreaterThan(4);
    expect(keys.length).toBe(12);
    expect(Math.min(...bass.map((note) => note.pitch))).toBeLessThan(48);
  });

  it("expands transpose, chords, and arpeggios", () => {
    const notes = [createNote(60, 0, 480, 100)];
    expect(expandMidiNotes(notes, { transpose: 2, chord: false, arp: false, arpRate: 120, arpOctaves: 1 })[0].pitch).toBe(62);
    expect(expandMidiNotes(notes, { transpose: 0, chord: true, arp: false, arpRate: 120, arpOctaves: 1 })).toHaveLength(3);
    expect(expandMidiNotes(notes, { transpose: 0, chord: false, arp: true, arpRate: 120, arpOctaves: 1 }).length).toBeGreaterThan(2);
  });
});
