import { PPQ } from "./time";
import type { NoteEvent } from "./types";
import { uid } from "./ids";

interface MidiNote {
  pitch: number;
  start: number;
  length: number;
  velocity: number;
  channel: number;
}

function readVar(bytes: Uint8Array, index: { i: number }): number {
  let value = 0;
  for (let n = 0; n < 4; n++) {
    const b = bytes[index.i++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return value;
}

export function parseMidi(bytes: Uint8Array): { tempo: number; notes: NoteEvent[]; ppq: number } {
  if (bytes.length < 14) throw new Error("MIDI file too small");
  const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (header !== "MThd") throw new Error("Not a MIDI file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tracks = view.getUint16(10, false);
  const division = view.getUint16(12, false);
  const ppq = division & 0x8000 ? PPQ : division || PPQ;
  let offset = 14;
  let tempo = 120;
  const collected: MidiNote[] = [];

  for (let t = 0; t < tracks && offset + 8 <= bytes.length; t++) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = view.getUint32(offset + 4, false);
    offset += 8;
    if (id !== "MTrk") {
      offset += size;
      continue;
    }
    const end = offset + size;
    const cursor = { i: offset };
    let tick = 0;
    let running = 0;
    const open = new Map<string, { start: number; velocity: number }>();
    while (cursor.i < end) {
      tick += readVar(bytes, cursor);
      let status = bytes[cursor.i];
      if (status < 0x80) status = running;
      else {
        cursor.i++;
        running = status;
      }
      const type = status & 0xf0;
      const channel = status & 0x0f;
      if (status === 0xff) {
        const meta = bytes[cursor.i++];
        const len = readVar(bytes, cursor);
        if (meta === 0x51 && len === 3) {
          const us = (bytes[cursor.i] << 16) | (bytes[cursor.i + 1] << 8) | bytes[cursor.i + 2];
          if (us > 0) tempo = Math.round(60000000 / us);
        }
        cursor.i += len;
      } else if (status === 0xf0 || status === 0xf7) {
        const len = readVar(bytes, cursor);
        cursor.i += len;
      } else if (type === 0x90 || type === 0x80) {
        const pitch = bytes[cursor.i++];
        const velocity = bytes[cursor.i++];
        const key = `${channel}:${pitch}`;
        if (type === 0x90 && velocity > 0) {
          open.set(key, { start: tick, velocity });
        } else {
          const started = open.get(key);
          if (started) {
            collected.push({
              pitch,
              start: started.start,
              length: Math.max(1, tick - started.start),
              velocity: started.velocity,
              channel,
            });
            open.delete(key);
          }
        }
      } else if (type === 0xc0 || type === 0xd0) {
        cursor.i++;
      } else {
        cursor.i += 2;
      }
    }
    offset = end;
  }

  const scale = PPQ / ppq;
  const notes: NoteEvent[] = collected.map((note) => ({
    id: uid("note"),
    pitch: note.pitch,
    start: Math.round(note.start * scale),
    length: Math.max(1, Math.round(note.length * scale)),
    velocity: note.velocity,
  }));
  return { tempo, notes, ppq };
}

function writeVar(value: number): number[] {
  const bytes = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    bytes.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return bytes;
}

export function encodeMidi(notes: NoteEvent[], tempo: number): Uint8Array {
  const events: { tick: number; data: number[] }[] = [];
  const us = Math.round(60000000 / Math.max(20, tempo));
  events.push({ tick: 0, data: [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff] });
  for (const note of notes) {
    events.push({ tick: note.start, data: [0x90, note.pitch & 0x7f, Math.max(1, note.velocity & 0x7f)] });
    events.push({ tick: note.start + note.length, data: [0x80, note.pitch & 0x7f, 0] });
  }
  events.push({ tick: notes.reduce((max, n) => Math.max(max, n.start + n.length), 0), data: [0xff, 0x2f, 0x00] });
  events.sort((a, b) => a.tick - b.tick || a.data[0] - b.data[0]);

  const track: number[] = [];
  let last = 0;
  for (const event of events) {
    track.push(...writeVar(event.tick - last), ...event.data);
    last = event.tick;
  }

  const header = [
    0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x01, (PPQ >> 8) & 0xff, PPQ & 0xff,
    0x4d, 0x54, 0x72, 0x6b, (track.length >> 24) & 0xff, (track.length >> 16) & 0xff, (track.length >> 8) & 0xff, track.length & 0xff,
  ];
  return new Uint8Array([...header, ...track]);
}
