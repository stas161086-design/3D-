import type { EffectSlot, EffectType, InstrumentKind, SynthParams } from "./types";
import { uid } from "./ids";

export interface InstrumentPreset {
  id: string;
  nameRu: string;
  nameEn: string;
  instrument: InstrumentKind;
  synth: SynthParams;
}

const baseSynth = (partial: Partial<SynthParams>): SynthParams => ({
  wave: "sawtooth",
  cutoff: 2400,
  resonance: 0.8,
  attack: 0.01,
  decay: 0.18,
  sustain: 0.7,
  release: 0.25,
  detune: 0,
  ...partial,
});

export const INSTRUMENT_PRESETS: InstrumentPreset[] = [
  { id: "keys-warm", nameRu: "Тёплые клавиши", nameEn: "Warm keys", instrument: "synth", synth: baseSynth({ wave: "triangle", cutoff: 1800, attack: 0.02, release: 0.4, sustain: 0.65 }) },
  { id: "bass-round", nameRu: "Круглый бас", nameEn: "Round bass", instrument: "synth", synth: baseSynth({ wave: "sawtooth", cutoff: 700, resonance: 1.4, attack: 0.005, decay: 0.12, sustain: 0.55, release: 0.12 }) },
  { id: "lead-bright", nameRu: "Яркий лид", nameEn: "Bright lead", instrument: "synth", synth: baseSynth({ wave: "square", cutoff: 3200, resonance: 2.2, attack: 0.008, release: 0.18, detune: 6 }) },
  { id: "pad-soft", nameRu: "Мягкий пэд", nameEn: "Soft pad", instrument: "synth", synth: baseSynth({ wave: "sine", cutoff: 1400, attack: 0.25, decay: 0.4, sustain: 0.8, release: 0.8 }) },
  { id: "pluck-short", nameRu: "Короткий щипок", nameEn: "Short pluck", instrument: "synth", synth: baseSynth({ wave: "triangle", cutoff: 2600, attack: 0.002, decay: 0.16, sustain: 0.15, release: 0.12 }) },
  { id: "kit-studio", nameRu: "Студийный кит", nameEn: "Studio kit", instrument: "drums", synth: baseSynth({ wave: "sine", cutoff: 4000 }) },
  { id: "kit-tight", nameRu: "Плотный кит", nameEn: "Tight kit", instrument: "drums", synth: baseSynth({ wave: "sine", cutoff: 5000 }) },
  { id: "sampler-basic", nameRu: "Сэмплер", nameEn: "Sampler", instrument: "sampler", synth: baseSynth({ wave: "sine", attack: 0.005, release: 0.2 }) },
];

export const EFFECT_DEFAULTS: Record<EffectType, Record<string, number>> = {
  eq: { low: 0, mid: 0, high: 0, midFreq: 1000 },
  compressor: { threshold: -18, ratio: 3, attack: 0.01, release: 0.18 },
  reverb: { mix: 0.28, decay: 1.6 },
  delay: { time: 0.28, feedback: 0.32, mix: 0.25 },
  chorus: { rate: 0.8, depth: 0.004, mix: 0.35 },
  distortion: { drive: 0.35, mix: 0.4 },
  limiter: { threshold: -1.5, release: 0.08 },
};

export function makeEffect(type: EffectType): EffectSlot {
  return { id: uid("fx"), type, enabled: true, params: { ...EFFECT_DEFAULTS[type] } };
}

export function presetById(id: string): InstrumentPreset {
  return INSTRUMENT_PRESETS.find((preset) => preset.id === id) ?? INSTRUMENT_PRESETS[0];
}
