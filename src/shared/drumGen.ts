import { createNote } from "./project";
import { PPQ, ticksPerBar } from "./time";
import type { NoteEvent } from "./types";

export type DrumStyle = "pop" | "rock" | "hiphop" | "electronic";

export interface DrumGenOptions {
  style: DrumStyle;
  complexity: number;
  loudness: number;
  bars: number;
  beatsPerBar?: number;
}

function vel(base: number, loudness: number, spread = 8): number {
  const value = base * (0.45 + loudness * 0.55) + (Math.random() * spread - spread / 2);
  return Math.max(1, Math.min(127, Math.round(value)));
}

export function generateDrumPart(options: DrumGenOptions): NoteEvent[] {
  const bars = Math.max(1, options.bars);
  const beats = options.beatsPerBar ?? 4;
  const barTicks = ticksPerBar(beats);
  const step = PPQ / 4;
  const complexity = Math.max(0, Math.min(1, options.complexity));
  const notes: NoteEvent[] = [];

  for (let bar = 0; bar < bars; bar++) {
    const origin = bar * barTicks;
    for (let i = 0; i < beats * 4; i++) {
      const start = origin + i * step;
      const onBeat = i % 4 === 0;
      const backbeat = i === 4 || i === 12;

      if (options.style === "pop" || options.style === "rock") {
        if (onBeat || (complexity > 0.55 && i === 10)) notes.push(createNote(36, start, step, vel(112, options.loudness)));
        if (backbeat) notes.push(createNote(38, start, step, vel(108, options.loudness)));
        if (complexity > 0.25 || i % 2 === 0) notes.push(createNote(42, start, step / 2, vel(i % 2 === 0 ? 80 : 58, options.loudness)));
        if (complexity > 0.7 && i === 14) notes.push(createNote(46, start, step, vel(74, options.loudness)));
      } else if (options.style === "hiphop") {
        if (i === 0 || i === 7 || (complexity > 0.5 && i === 10)) notes.push(createNote(36, start, step, vel(114, options.loudness)));
        if (backbeat) notes.push(createNote(38, start, step, vel(100, options.loudness)));
        if (i % 2 === 0 || complexity > 0.6) notes.push(createNote(42, start, step / 2, vel(70, options.loudness, 12)));
      } else {
        if (onBeat) notes.push(createNote(36, start, step, vel(118, options.loudness)));
        if (backbeat) notes.push(createNote(39, start, step, vel(96, options.loudness)));
        notes.push(createNote(42, start, step / 2, vel(76, options.loudness)));
        if (complexity > 0.45 && i % 4 === 2) notes.push(createNote(46, start, step, vel(68, options.loudness)));
      }
    }
    if (bar === bars - 1 && complexity > 0.4) notes.push(createNote(49, origin, PPQ, vel(100, options.loudness)));
  }
  return notes;
}
