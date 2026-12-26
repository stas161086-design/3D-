import { createNote } from "./project";
import { PPQ, ticksPerBar } from "./time";
import type { NoteEvent } from "./types";

const PROGRESSION = [
  [60, 64, 67],
  [55, 59, 62],
  [57, 60, 64],
  [53, 57, 60],
];

export function generateBassPart(bars: number, loudness = 0.8): NoteEvent[] {
  const notes: NoteEvent[] = [];
  const bar = ticksPerBar();
  for (let index = 0; index < Math.max(1, bars); index++) {
    const root = PROGRESSION[index % PROGRESSION.length][0] - 24;
    for (let beat = 0; beat < 4; beat++) {
      const velocity = Math.round(70 + loudness * 40 - (beat % 2) * 6);
      notes.push(createNote(root, index * bar + beat * PPQ, Math.round(PPQ * 0.8), velocity));
    }
  }
  return notes;
}

export function generateChordPart(bars: number, loudness = 0.75): NoteEvent[] {
  const notes: NoteEvent[] = [];
  const bar = ticksPerBar();
  for (let index = 0; index < Math.max(1, bars); index++) {
    const chord = PROGRESSION[index % PROGRESSION.length];
    const velocity = Math.round(62 + loudness * 36);
    for (const pitch of chord) notes.push(createNote(pitch, index * bar, bar - PPQ / 8, velocity));
  }
  return notes;
}
