import { createNote } from "./project";
import type { MidiFx, NoteEvent } from "./types";

export const DEFAULT_MIDI_FX: MidiFx = { transpose: 0, chord: false, arp: false, arpRate: 120, arpOctaves: 1 };

export function expandMidiNotes(notes: NoteEvent[], fx: MidiFx | undefined): NoteEvent[] {
  const midi = fx ?? DEFAULT_MIDI_FX;
  const shifted = notes.map((note) => ({ ...note, pitch: clampPitch(note.pitch + midi.transpose) }));
  const voiced = midi.chord
    ? shifted.flatMap((note) => [note, createNote(clampPitch(note.pitch + 4), note.start, note.length, note.velocity), createNote(clampPitch(note.pitch + 7), note.start, note.length, Math.max(1, note.velocity - 8))])
    : shifted;
  if (!midi.arp) return voiced;
  const rate = Math.max(30, midi.arpRate);
  const octaves = Math.max(1, Math.min(3, Math.round(midi.arpOctaves)));
  return voiced.flatMap((note) => {
    const steps = Math.max(1, Math.floor(note.length / rate));
    return Array.from({ length: steps }, (_, index) => {
      const octave = Math.floor(index / 3) % octaves;
      const tone = [0, 4, 7][index % 3];
      return createNote(clampPitch(note.pitch + tone + octave * 12), note.start + index * rate, Math.max(20, rate - 8), note.velocity);
    });
  });
}

function clampPitch(pitch: number): number {
  return Math.max(0, Math.min(127, Math.round(pitch)));
}
