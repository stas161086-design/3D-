export type TrackType = "audio" | "instrument";
export type InstrumentKind = "synth" | "drums" | "sampler";
export type EffectType = "eq" | "compressor" | "reverb" | "delay" | "chorus" | "distortion" | "limiter";
export type InsertType = EffectType | "vst";

export interface VstPluginRef {
  path: string;
  classId: string;
  name: string;
  vendor: string;
  instrument: boolean;
  params: Record<string, number>;
}

export interface VstParamInfo {
  id: number;
  title: string;
  value: number;
}

export interface VstScanItem {
  path: string;
  classId: string;
  name: string;
  vendor: string;
  instrument: boolean;
}
export type Locale = "ru" | "en";

export interface NoteEvent {
  id: string;
  pitch: number;
  start: number;
  length: number;
  velocity: number;
}

export interface AudioClipData {
  name: string;
  sampleRate: number;
  channels: number;
  /** Interleaved or planar stored as base64 of 16-bit PCM WAV for portability. */
  wavBase64: string;
  offset: number;
  fadeIn: number;
  fadeOut: number;
  gain: number;
}

export interface Region {
  id: string;
  name: string;
  start: number;
  length: number;
  loopCount: number;
  color: string;
  notes: NoteEvent[];
  audio: AudioClipData | null;
}

export interface EffectSlot {
  id: string;
  type: InsertType;
  enabled: boolean;
  params: Record<string, number>;
  vst?: VstPluginRef | null;
}

export interface Send {
  auxId: string;
  amount: number;
}

export interface AutoPoint {
  tick: number;
  value: number;
}

export interface SynthParams {
  wave: OscillatorType;
  cutoff: number;
  resonance: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  detune: number;
}

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  instrument: InstrumentKind;
  presetId: string;
  color: string;
  mute: boolean;
  solo: boolean;
  arm: boolean;
  volume: number;
  pan: number;
  inserts: EffectSlot[];
  sends: Send[];
  regions: Region[];
  automationVolume: AutoPoint[];
  automationPan: AutoPoint[];
  synth: SynthParams;
  samplerRoot: number;
  samplerWav: string | null;
  vst: VstPluginRef | null;
  liveCells: LiveCell[];
}

export interface AuxBus {
  id: string;
  name: string;
  volume: number;
  pan: number;
  mute: boolean;
  inserts: EffectSlot[];
}

export interface MasterBus {
  volume: number;
  inserts: EffectSlot[];
}

export interface LiveCell {
  id: string;
  scene: number;
  region: Region | null;
}

export interface LiveState {
  sceneCount: number;
  playing: Record<string, string | null>;
}

export interface CycleRange {
  enabled: boolean;
  start: number;
  end: number;
}

export interface Project {
  version: 1;
  name: string;
  tempo: number;
  beatsPerBar: number;
  tracks: Track[];
  auxes: AuxBus[];
  master: MasterBus;
  cycle: CycleRange;
  lengthTicks: number;
}

export interface TransportState {
  playing: boolean;
  recording: boolean;
  metronome: boolean;
  countIn: boolean;
  position: number;
}
