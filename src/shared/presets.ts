import type { EffectSlot, EffectType, InstrumentFamily, InstrumentKind, SampleMode, SynthParams, TonePatch } from "./types";
import { uid } from "./ids";

export interface InstrumentPreset {
  id: string;
  nameRu: string;
  nameEn: string;
  instrument: InstrumentKind;
  family: InstrumentFamily;
  synth: SynthParams;
  tone: TonePatch;
  sampleMode: SampleMode;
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

const tone = (partial: Partial<TonePatch> = {}): TonePatch => ({ mode: 0, color: 0.5, motion: 0.3, ...partial });

function preset(
  id: string,
  nameRu: string,
  nameEn: string,
  instrument: InstrumentKind,
  family: InstrumentFamily,
  extra: Partial<Pick<InstrumentPreset, "synth" | "tone" | "sampleMode">> = {},
): InstrumentPreset {
  return {
    id,
    nameRu,
    nameEn,
    instrument,
    family,
    synth: extra.synth ?? baseSynth({}),
    tone: extra.tone ?? tone(),
    sampleMode: extra.sampleMode ?? "keys",
  };
}

export const INSTRUMENT_PRESETS: InstrumentPreset[] = [
  preset("keys-warm", "Тёплые клавиши", "Warm keys", "synth", "keys", { synth: baseSynth({ wave: "triangle", cutoff: 1800, attack: 0.02, release: 0.4, sustain: 0.65 }) }),
  preset("piano-studio", "Рояль", "Grand piano", "piano", "keys"),
  preset("epiano", "Электропиано", "Electric piano", "epiano", "keys", { tone: tone({ color: 0.55 }) }),
  preset("clav", "Клавинет", "Clav", "clav", "keys"),
  preset("organ", "Орган", "Tonewheel organ", "organ", "keys", { tone: tone({ motion: 0.45 }) }),
  preset("mellotron", "Ленточный хор", "Tape choir", "mellotron", "keys"),
  preset("bass-round", "Круглый бас", "Round bass", "synth", "bass", { synth: baseSynth({ wave: "sawtooth", cutoff: 700, resonance: 1.4, attack: 0.005, decay: 0.12, sustain: 0.55, release: 0.12 }) }),
  preset("studio-bass", "Студийный бас", "Studio bass", "bass", "bass"),
  preset("monobass", "Монобас", "Mono bass", "monobass", "bass", { tone: tone({ color: 0.35 }) }),
  preset("lead-bright", "Яркий лид", "Bright lead", "synth", "synth", { synth: baseSynth({ wave: "square", cutoff: 3200, resonance: 2.2, attack: 0.008, release: 0.18, detune: 6 }) }),
  preset("pad-soft", "Мягкий пэд", "Soft pad", "synth", "synth", { synth: baseSynth({ wave: "sine", cutoff: 1400, attack: 0.25, decay: 0.4, sustain: 0.8, release: 0.8 }) }),
  preset("pluck-short", "Короткий щипок", "Short pluck", "synth", "synth", { synth: baseSynth({ wave: "triangle", cutoff: 2600, attack: 0.002, decay: 0.16, sustain: 0.15, release: 0.12 }) }),
  preset("spectrum", "Спектр", "Spectrum", "spectrum", "synth", { tone: tone({ color: 0.4, motion: 0.5 }) }),
  preset("retro", "Ретро", "Retro", "retro", "synth", { tone: tone({ mode: 0 }) }),
  preset("retro-fm", "Ретро FM", "Retro FM", "retro", "synth", { tone: tone({ mode: 2, color: 0.6 }) }),
  preset("triple", "Три осциллятора", "Triple oscillator", "triple", "synth", { tone: tone({ motion: 0.55 }) }),
  preset("analog", "Аналог", "Analog", "analog", "synth"),
  preset("fm", "FM", "FM", "fm", "synth", { tone: tone({ color: 0.65 }) }),
  preset("pad80", "Пэд", "Poly pad", "pad80", "synth"),
  preset("poly", "Поли", "Polysynth", "poly", "synth"),
  preset("model", "Модель", "String model", "model", "synth", { tone: tone({ color: 0.4 }) }),
  preset("vocoder", "Вокодер", "Vocoder", "vocoder", "synth", { tone: tone({ color: 0.45, motion: 0.4 }) }),
  preset("sampler-basic", "Сэмплер", "Sampler", "sampler", "sampler"),
  preset("quick-sampler", "Быстрый сэмплер", "Quick sampler", "sampler", "sampler"),
  preset("slice-sampler", "Нарезка", "Slice sampler", "sampler", "sampler", { sampleMode: "slice", tone: tone({ mode: 1 }) }),
  preset("grain", "Зерно", "Grain", "grain", "sampler", { sampleMode: "grain" }),
  preset("strings", "Струнные", "Strings", "strings", "acoustic", { tone: tone({ motion: 0.35 }) }),
  preset("horns", "Духовые", "Horns", "horns", "acoustic"),
  preset("kit-studio", "Студийный кит", "Studio kit", "drums", "drums", { synth: baseSynth({ wave: "sine", cutoff: 4000 }) }),
  preset("kit-tight", "Плотный кит", "Tight kit", "drums", "drums", { synth: baseSynth({ wave: "sine", cutoff: 5000 }) }),
  preset("acoustic-kit", "Акустический кит", "Acoustic kit", "kit", "drums"),
  preset("drum-pads", "Пэды", "Drum pads", "pads", "drums"),
  preset("drum-synth", "Драм-синт", "Drum synth", "drumsynth", "drums"),
  preset("beatbox", "Ритм-машина", "Beat machine", "beatbox", "drums"),
  preset("external", "Внешний инструмент", "External instrument", "external", "utility"),
];

export const FAMILY_ORDER: InstrumentFamily[] = ["keys", "bass", "synth", "sampler", "acoustic", "drums", "utility"];

export const EFFECT_TYPES: EffectType[] = [
  "eq", "compressor", "gate", "deesser", "reverb", "delay", "tape", "chorus", "flanger", "phaser",
  "distortion", "saturate", "amp", "bitcrush", "autofilter", "width", "limiter",
];

export const EFFECT_DEFAULTS: Record<EffectType, Record<string, number>> = {
  eq: { low: 0, mid: 0, high: 0, midFreq: 1000, hp: 20, lp: 18000 },
  compressor: { threshold: -18, ratio: 3, attack: 0.01, release: 0.18 },
  reverb: { mix: 0.28, decay: 1.6 },
  delay: { time: 0.28, feedback: 0.32, mix: 0.25 },
  chorus: { rate: 0.8, depth: 0.004, mix: 0.35 },
  distortion: { drive: 0.35, mix: 0.4 },
  limiter: { threshold: -1.5, release: 0.08 },
  gate: { threshold: 0.04 },
  deesser: { threshold: -22, freq: 5500 },
  flanger: { rate: 0.25, depth: 0.002, feedback: 0.35, mix: 0.4 },
  phaser: { rate: 0.4, depth: 600, mix: 0.45 },
  bitcrush: { bits: 6, mix: 0.7 },
  tape: { time: 0.32, feedback: 0.38, tone: 2800, mix: 0.3 },
  saturate: { drive: 0.4, tone: 0.55, mix: 0.7 },
  amp: { drive: 0.45, tone: 0.5, mix: 0.8 },
  autofilter: { rate: 0.6, depth: 900, resonance: 4, cutoff: 700 },
  width: { width: 1.2 },
};

export function makeEffect(type: EffectType): EffectSlot {
  return { id: uid("fx"), type, enabled: true, params: { ...EFFECT_DEFAULTS[type] } };
}

export function presetById(id: string): InstrumentPreset {
  return INSTRUMENT_PRESETS.find((preset) => preset.id === id) ?? INSTRUMENT_PRESETS[0];
}
