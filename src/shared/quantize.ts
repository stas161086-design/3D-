import type { NoteEvent } from "./types";
import { quantizeTicks } from "./time";

export const GRID = {
  quarter: 480,
  eighth: 240,
  sixteenth: 120,
  thirtysecond: 60,
} as const;

export function quantizeNotes(notes: NoteEvent[], grid: number, strength = 1): NoteEvent[] {
  return notes.map((note) => {
    const target = quantizeTicks(note.start, grid);
    const start = note.start + (target - note.start) * strength;
    return { ...note, start: Math.max(0, Math.round(start)) };
  });
}
