import { uid } from "./ids";
import { ticksPerBar } from "./time";
import type { ChordEvent, ChordQuality } from "./types";

export const CHORD_QUALITIES: ChordQuality[] = ["maj", "min", "dom7", "min7", "maj7", "sus4"];
export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const INTERVALS: Record<ChordQuality, number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dom7: [0, 4, 7, 10],
  min7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus4: [0, 5, 7],
};

export function chordPitches(chord: ChordEvent, octave = 4): number[] {
  const root = 12 * (octave + 1) + ((chord.root % 12) + 12) % 12;
  return INTERVALS[chord.quality].map((interval) => root + interval);
}

export function chordLabel(chord: ChordEvent): string {
  const suffix = chord.quality === "maj" ? "" : chord.quality === "min" ? "m" : chord.quality;
  return `${NOTE_NAMES[((chord.root % 12) + 12) % 12]}${suffix}`;
}

export function defaultProgression(bars = 4, beatsPerBar = 4): ChordEvent[] {
  const bar = ticksPerBar(beatsPerBar);
  const roots = [0, 7, 9, 5];
  const qualities: ChordQuality[] = ["maj", "maj", "min", "maj"];
  return Array.from({ length: Math.max(1, bars) }, (_, index) => ({
    id: uid("chd"),
    start: index * bar,
    length: bar,
    root: roots[index % roots.length],
    quality: qualities[index % qualities.length],
  }));
}

export function chordAt(chords: ChordEvent[], tick: number): ChordEvent | undefined {
  return chords.find((chord) => tick >= chord.start && tick < chord.start + chord.length) ?? chords[chords.length - 1];
}
