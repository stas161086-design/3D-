import { chordAt, chordPitches, defaultProgression } from "./chords";
import { generateDrumPart, type DrumStyle } from "./drumGen";
import { createNote } from "./project";
import { PPQ, ticksPerBar } from "./time";
import type { ChordEvent, NoteEvent, SessionRole } from "./types";

export interface SessionOptions {
  role: SessionRole;
  style: DrumStyle;
  complexity: number;
  intensity: number;
  bars: number;
  chords: ChordEvent[];
  beatsPerBar?: number;
}

export function generateSessionPart(options: SessionOptions): NoteEvent[] {
  const bars = Math.max(1, options.bars);
  const beats = options.beatsPerBar ?? 4;
  const chords = options.chords.length ? options.chords : defaultProgression(bars, beats);
  if (options.role === "drums") {
    return generateDrumPart({
      style: options.style,
      complexity: options.complexity,
      loudness: options.intensity,
      bars,
      beatsPerBar: beats,
    });
  }
  const notes: NoteEvent[] = [];
  const bar = ticksPerBar(beats);
  const complexity = clamp(options.complexity);
  const intensity = clamp(options.intensity);
  for (let index = 0; index < bars; index++) {
    const chord = chordAt(chords, index * bar) ?? chords[0];
    if (options.role === "bass") notes.push(...bassBar(chord, index * bar, bar, complexity, intensity));
    else notes.push(...keysBar(chord, index * bar, bar, complexity, intensity));
  }
  return notes;
}

function bassBar(chord: ChordEvent, origin: number, bar: number, complexity: number, intensity: number): NoteEvent[] {
  const root = chordPitches(chord, 2)[0];
  const fifth = root + 7;
  const velocity = Math.round(78 + intensity * 40);
  const notes = [createNote(root, origin, PPQ * 0.9, velocity)];
  if (complexity > 0.25) notes.push(createNote(root, origin + PPQ * 2, PPQ * 0.8, velocity - 8));
  if (complexity > 0.5) notes.push(createNote(fifth, origin + PPQ * 3, PPQ * 0.7, velocity - 12));
  if (complexity > 0.75) notes.push(createNote(root + 12, origin + bar - PPQ / 2, PPQ / 2, velocity - 16));
  return notes;
}

function keysBar(chord: ChordEvent, origin: number, bar: number, complexity: number, intensity: number): NoteEvent[] {
  const pitches = chordPitches(chord, 4);
  const velocity = Math.round(64 + intensity * 36);
  if (complexity < 0.45) return pitches.map((pitch) => createNote(pitch, origin, bar - PPQ / 8, velocity));
  const step = complexity > 0.75 ? PPQ / 2 : PPQ;
  const notes: NoteEvent[] = [];
  for (let tick = 0; tick < bar - step / 2; tick += step) {
    const pitch = pitches[(tick / step) % pitches.length];
    notes.push(createNote(pitch, origin + tick, Math.round(step * 0.85), velocity - (tick % PPQ === 0 ? 0 : 8)));
  }
  return notes;
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}
