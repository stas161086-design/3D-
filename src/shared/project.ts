import { uid } from "./ids";
import { defaultProgression } from "./chords";
import { DEFAULT_ENGINE_SETTINGS, normalizeEngineSettings } from "../core/settings";
import { DEFAULT_MIDI_FX } from "./midiFx";
import { INSTRUMENT_PRESETS, makeEffect, presetById } from "./presets";
import { PPQ, ticksPerBar } from "./time";
import type { AuxBus, EffectSlot, InstrumentKind, NoteEvent, Project, Region, Track, TrackType } from "./types";

const COLORS = ["#d9843a", "#4c8dff", "#3cbf8f", "#c56bdc", "#e0c15a", "#e36b6b", "#6ec3d4", "#9aa4b2"];

export function createNote(pitch: number, start: number, length: number, velocity = 100): NoteEvent {
  return { id: uid("note"), pitch, start, length, velocity };
}

export function createRegion(partial: Partial<Region> & { start: number; length: number; name?: string }): Region {
  return {
    id: uid("reg"),
    name: partial.name ?? "Region",
    start: partial.start,
    length: partial.length,
    loopCount: partial.loopCount ?? 1,
    color: partial.color ?? "#4c8dff",
    notes: partial.notes ?? [],
    audio: partial.audio ?? null,
  };
}

export function createTrack(type: TrackType, index: number, instrument: InstrumentKind = "synth"): Track {
  const preset = instrument === "drums" ? presetById("kit-studio") : instrument === "sampler" ? presetById("sampler-basic") : INSTRUMENT_PRESETS.find((item) => item.instrument === instrument) ?? presetById("keys-warm");
  return {
    id: uid("trk"),
    name: type === "audio" ? `Audio ${index + 1}` : `Instrument ${index + 1}`,
    type,
    instrument: preset.instrument,
    presetId: preset.id,
    color: COLORS[index % COLORS.length],
    mute: false,
    solo: false,
    arm: false,
    volume: 0.85,
    pan: 0,
    inserts: [],
    sends: [],
    regions: [],
    automationVolume: [],
    automationPan: [],
    synth: { ...preset.synth },
    samplerRoot: 60,
    samplerWav: null,
    sampleMode: preset.sampleMode,
    tone: { ...preset.tone },
    midiFx: { ...DEFAULT_MIDI_FX },
    vst: null,
    liveCells: [],
  };
}

export function createAux(name: string): AuxBus {
  return { id: uid("aux"), name, volume: 0.8, pan: 0, mute: false, inserts: [] };
}

export function createEmptyProject(name = "Новый проект"): Project {
  const reverb = createAux("Reverb");
  const delay = createAux("Delay");
  return {
    version: 1,
    name,
    tempo: 110,
    beatsPerBar: 4,
    tracks: [],
    auxes: [reverb, delay],
    master: { volume: 0.85, inserts: [makeEffect("limiter")] },
    cycle: { enabled: false, start: 0, end: ticksPerBar() * 4 },
    lengthTicks: ticksPerBar() * 32,
    chords: defaultProgression(4),
    markers: [],
    keyRoot: 0,
    keyMode: "major",
    engine: { ...DEFAULT_ENGINE_SETTINGS },
  };
}

function drumPattern(): NoteEvent[] {
  const notes: NoteEvent[] = [];
  const bar = ticksPerBar();
  for (let barIndex = 0; barIndex < 4; barIndex++) {
    const origin = barIndex * bar;
    for (let step = 0; step < 16; step++) {
      const start = origin + step * (PPQ / 4);
      if (step % 4 === 0) notes.push(createNote(36, start, PPQ / 8, 112));
      if (step === 4 || step === 12) notes.push(createNote(38, start, PPQ / 8, 104));
      notes.push(createNote(42, start, PPQ / 16, step % 2 === 0 ? 78 : 58));
    }
    if (barIndex === 3) notes.push(createNote(49, origin, PPQ, 96));
  }
  return notes;
}

function bassPattern(): NoteEvent[] {
  const roots = [36, 36, 43, 41];
  const notes: NoteEvent[] = [];
  for (let bar = 0; bar < 4; bar++) {
    for (let beat = 0; beat < 4; beat++) {
      notes.push(createNote(roots[bar], bar * ticksPerBar() + beat * PPQ, PPQ * 0.85, 108));
    }
  }
  return notes;
}

function chordPattern(): NoteEvent[] {
  const chords = [
    [60, 64, 67],
    [60, 64, 67],
    [55, 59, 62],
    [57, 60, 64],
  ];
  const notes: NoteEvent[] = [];
  chords.forEach((chord, bar) => {
    chord.forEach((pitch) => notes.push(createNote(pitch, bar * ticksPerBar(), ticksPerBar() - PPQ / 8, 84)));
  });
  return notes;
}

export function createDemoProject(): Project {
  const project = createEmptyProject("Демо");
  project.tempo = 108;

  const drums = createTrack("instrument", 0, "drums");
  drums.name = "Барабаны";
  drums.presetId = "kit-studio";
  drums.regions.push(createRegion({ name: "Грув", start: 0, length: ticksPerBar() * 4, notes: drumPattern(), color: drums.color }));

  const bass = createTrack("instrument", 1, "synth");
  bass.name = "Бас";
  bass.presetId = "bass-round";
  bass.synth = { ...presetById("bass-round").synth };
  bass.regions.push(createRegion({ name: "Бас", start: 0, length: ticksPerBar() * 4, notes: bassPattern(), color: bass.color }));

  const keys = createTrack("instrument", 2, "synth");
  keys.name = "Клавиши";
  keys.presetId = "keys-warm";
  keys.regions.push(createRegion({ name: "Аккорды", start: 0, length: ticksPerBar() * 4, notes: chordPattern(), color: keys.color }));
  keys.sends = [{ auxId: project.auxes[0].id, amount: 0.22 }];

  const reverbFx: EffectSlot = { id: uid("fx"), type: "reverb", enabled: true, params: { mix: 1, decay: 1.8 } };
  project.auxes[0].inserts = [reverbFx];
  const delayFx: EffectSlot = { id: uid("fx"), type: "delay", enabled: true, params: { time: 0.3, feedback: 0.28, mix: 1 } };
  project.auxes[1].inserts = [delayFx];

  project.tracks = [drums, bass, keys];
  project.cycle = { enabled: true, start: 0, end: ticksPerBar() * 4 };
  return project;
}

export function cloneProject(project: Project): Project {
  return structuredClone(project);
}

export function projectDuration(project: Project): number {
  let end = project.cycle.end;
  for (const track of project.tracks) {
    for (const region of track.regions) {
      end = Math.max(end, region.start + region.length * Math.max(1, region.loopCount));
    }
  }
  return Math.max(end, ticksPerBar(project.beatsPerBar) * 8);
}

export function serializeProject(project: Project): string {
  return JSON.stringify(project);
}

export function parseProject(text: string): Project {
  const data = JSON.parse(text) as Project;
  if (!data || data.version !== 1 || !Array.isArray(data.tracks)) throw new Error("Invalid project");
  for (const track of data.tracks) {
    track.vst ??= null;
    track.sampleMode ??= "keys";
    track.tone ??= { mode: 0, color: 0.5, motion: 0.3 };
    track.midiFx ??= { ...DEFAULT_MIDI_FX };
    track.inserts ??= [];
    for (const slot of track.inserts) slot.vst ??= null;
  }
  for (const aux of data.auxes ?? []) {
    for (const slot of aux.inserts ?? []) slot.vst ??= null;
  }
  for (const slot of data.master?.inserts ?? []) slot.vst ??= null;
  data.chords ??= defaultProgression(4, data.beatsPerBar ?? 4);
  data.markers ??= [];
  data.keyRoot ??= 0;
  data.keyMode ??= "major";
  data.engine = normalizeEngineSettings(data.engine);
  return data;
}

export function findTrack(project: Project, id: string | null): Track | undefined {
  return project.tracks.find((track) => track.id === id);
}

export function findRegion(project: Project, regionId: string | null): { track: Track; region: Region } | undefined {
  if (!regionId) return undefined;
  for (const track of project.tracks) {
    const region = track.regions.find((item) => item.id === regionId);
    if (region) return { track, region };
  }
  return undefined;
}

export function anySolo(project: Project): boolean {
  return project.tracks.some((track) => track.solo);
}

export function trackAudible(project: Project, track: Track): boolean {
  if (track.mute) return false;
  if (anySolo(project) && !track.solo) return false;
  return true;
}
