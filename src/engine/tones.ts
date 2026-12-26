import type { InstrumentKind, TonePatch } from "../shared/types";

const TAU = Math.PI * 2;

export function midiToFreq(pitch: number): number {
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

function env(t: number, duration: number, attack: number, release: number): number {
  if (t < 0 || t > duration + release) return 0;
  if (t < attack) return t / Math.max(0.001, attack);
  if (t < duration) return 1;
  return Math.max(0, 1 - (t - duration) / Math.max(0.01, release));
}

function soft(sample: number): number {
  return Math.tanh(sample);
}

function noise(seed: number): number {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return (value - Math.floor(value)) * 2 - 1;
}

function write(out: Float32Array, sampleRate: number, fill: (t: number, i: number) => number): void {
  for (let i = 0; i < out.length; i++) out[i] = soft(fill(i / sampleRate, i));
}

function pluck(freq: number, seconds: number, sampleRate: number, amp: number, damp: number): Float32Array {
  const length = Math.max(1, Math.floor(seconds * sampleRate));
  const out = new Float32Array(length);
  const period = Math.max(2, Math.round(sampleRate / Math.max(30, freq)));
  for (let i = 0; i < period && i < length; i++) out[i] = noise(i + freq) * amp;
  for (let i = period; i < length; i++) {
    const next = i - period + 1 < length ? out[i - period + 1] : out[i - period];
    out[i] = damp * 0.5 * (out[i - period] + next);
  }
  return out;
}

export function isDrumKind(kind: InstrumentKind): boolean {
  return kind === "drums" || kind === "kit" || kind === "pads" || kind === "drumsynth" || kind === "beatbox";
}

export function needsSample(kind: InstrumentKind): boolean {
  return kind === "sampler" || kind === "grain";
}

export function renderTone(
  kind: InstrumentKind,
  pitch: number,
  velocity: number,
  duration: number,
  sampleRate: number,
  tone: TonePatch,
  sample?: Float32Array,
): Float32Array {
  const amp = Math.max(0.02, velocity / 127) * 0.32;
  const freq = midiToFreq(pitch);
  const release = kind === "organ" || kind === "strings" || kind === "pad80" ? 0.35 : 0.18;
  const seconds = Math.max(0.05, duration) + release;
  const out = new Float32Array(Math.max(1, Math.floor(seconds * sampleRate)));
  const color = tone.color;
  const motion = tone.motion;
  const source = sample && sample.length > 8 ? sample : fallbackSample(sampleRate);

  if (kind === "grain" || (kind === "sampler" && tone.mode >= 1)) {
    write(out, sampleRate, (t, i) => {
      const gate = env(t, duration, 0.004, release);
      if (kind === "grain") {
        const grain = Math.floor(t * (8 + motion * 24));
        const start = Math.floor((grain * 997) % Math.max(1, source.length - 64));
        const local = (i * Math.pow(2, (pitch - 60) / 12)) % 64;
        return (source[(start + Math.floor(local)) % source.length] ?? 0) * amp * 2.2 * gate;
      }
      const offset = Math.floor((pitch % 16) * source.length / 16);
      const index = offset + Math.floor(t * sampleRate);
      return (source[index] ?? 0) * amp * 2.4 * gate;
    });
    return out;
  }

  if (kind === "model" || kind === "bass") {
    const damp = kind === "bass" ? 0.996 : 0.992 - color * 0.01;
    const body = pluck(freq, seconds, sampleRate, amp * (kind === "bass" ? 1.6 : 1.3), damp);
    for (let i = 0; i < out.length; i++) out[i] = body[i] * env(i / sampleRate, duration, 0.002, release);
    return out;
  }

  write(out, sampleRate, (t) => {
    const gate = env(t, duration, kind === "strings" || kind === "pad80" || kind === "mellotron" ? 0.08 : 0.006, release);
    if (kind === "piano") {
      let sample = 0;
      for (let harmonic = 1; harmonic <= 8; harmonic++) {
        const partial = freq * harmonic * (1 + 0.00035 * harmonic * harmonic);
        const decay = Math.exp(-t * (1.6 + harmonic * 0.55 + color));
        sample += Math.sin(TAU * partial * t) * decay / harmonic;
      }
      sample += noise(t * sampleRate) * Math.exp(-t * 40) * 0.15;
      return sample * amp * 1.4 * gate;
    }
    if (kind === "epiano") {
      const index = (1.4 + color * 2.5) * Math.exp(-t * (2.2 + motion));
      const mod = Math.sin(TAU * freq * t) * index;
      return Math.sin(TAU * freq * t + mod) * Math.exp(-t * 1.3) * amp * 1.5 * gate;
    }
    if (kind === "clav") {
      const wave = Math.sign(Math.sin(TAU * freq * t)) * 0.7 + Math.sin(TAU * freq * 2 * t) * 0.3;
      return wave * Math.exp(-t * (6 + color * 4)) * amp * 1.3 * gate;
    }
    if (kind === "organ") {
      const draw = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8];
      let sample = 0;
      for (let i = 0; i < draw.length; i++) sample += Math.sin(TAU * freq * draw[i] * t) * (i < 3 ? 0.28 : 0.12);
      const leslie = 1 + Math.sin(TAU * (4 + motion * 3) * t) * 0.08;
      return sample * leslie * amp * gate;
    }
    if (kind === "mellotron") {
      const wow = 1 + Math.sin(TAU * 4.5 * t) * 0.004;
      const choir = Math.sin(TAU * freq * wow * t) + 0.4 * Math.sin(TAU * freq * 2 * wow * t) + 0.2 * Math.sin(TAU * freq * 3 * t);
      return choir * amp * 0.7 * gate;
    }
    if (kind === "strings") {
      let sample = 0;
      for (const detune of [-0.7, 0, 0.8]) {
        const f = freq * Math.pow(2, detune / 12) * (1 + motion * 0.002);
        sample += Math.sin(TAU * f * t) + 0.35 * Math.sin(TAU * f * 2 * t);
      }
      return sample * amp * 0.28 * gate;
    }
    if (kind === "horns") {
      const open = Math.min(1, t * (3 + color * 4));
      const sample = Math.sin(TAU * freq * t) + open * 0.45 * Math.sin(TAU * freq * 2 * t) + open * 0.2 * Math.sin(TAU * freq * 3 * t);
      return sample * amp * 0.7 * gate;
    }
    if (kind === "fm") {
      const ratio = tone.mode >= 1 ? 3 : 2;
      const index = (0.8 + color * 3) * Math.exp(-t * (1.5 + motion * 2));
      return Math.sin(TAU * freq * t + Math.sin(TAU * freq * ratio * t) * index) * amp * 1.4 * gate;
    }
    if (kind === "triple" || kind === "analog" || kind === "poly" || kind === "retro" || kind === "pad80" || kind === "monobass" || kind === "synth") {
      const voices = kind === "triple" || kind === "poly" || kind === "pad80" ? 3 : kind === "retro" ? 2 : 1;
      let sample = 0;
      for (let voice = 0; voice < voices; voice++) {
        const f = freq * (1 + (voice - 1) * (0.004 + motion * 0.006));
        const phase = (t * f) % 1;
        if (kind === "retro" && tone.mode >= 2) sample += Math.sin(TAU * f * t + Math.sin(TAU * f * 2 * t));
        else if (kind === "analog" || kind === "monobass") sample += phase * 2 - 1;
        else sample += phase < 0.5 ? 1 : -1;
      }
      const bright = 0.35 + color * 0.65;
      return sample * bright * amp * (kind === "monobass" ? 0.7 : 0.35) * gate;
    }
    if (kind === "spectrum") {
      let sample = 0;
      for (let harmonic = 1; harmonic <= 12; harmonic++) {
        const tilt = Math.sin(t * (0.4 + motion) + harmonic) * 0.5 + 0.5;
        sample += Math.sin(TAU * freq * harmonic * t) * tilt / harmonic;
      }
      sample += noise(t * 80) * color * 0.08;
      return sample * amp * gate;
    }
    if (kind === "vocoder") {
      const carrier = Math.sign(Math.sin(TAU * freq * t));
      const formant = Math.sin(TAU * (500 + color * 700) * t) + 0.5 * Math.sin(TAU * (1200 + motion * 800) * t);
      return carrier * formant * amp * 0.45 * gate;
    }
    return Math.sin(TAU * freq * t) * amp * gate;
  });
  return out;
}

function fallbackSample(sampleRate: number): Float32Array {
  const length = Math.max(64, Math.floor(sampleRate * 0.4));
  const sample = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    sample[i] = Math.sin(TAU * 220 * t) * Math.exp(-t * 3) * 0.6;
  }
  return sample;
}

export function renderDrum(
  kind: InstrumentKind,
  pitch: number,
  velocity: number,
  sampleRate: number,
  tone: TonePatch,
): Float32Array {
  const amp = Math.max(0.05, velocity / 127);
  const kick = pitch === 35 || pitch === 36;
  const snare = pitch === 38 || pitch === 40;
  const clap = pitch === 39;
  const hat = pitch === 42 || pitch === 44;
  const open = pitch === 46;
  const tom = pitch >= 41 && pitch <= 50 && !kick && !snare && !clap && !hat && !open;
  const seconds = kind === "beatbox" && kick ? 0.9 : open ? 0.34 : hat || clap ? 0.12 : kind === "pads" ? 0.16 : kick ? 0.4 : 0.28;
  const out = new Float32Array(Math.max(1, Math.floor(seconds * sampleRate)));
  const bright = 0.35 + tone.color * 0.65;
  write(out, sampleRate, (t, i) => {
    const n = noise(i + pitch * 17 + kind.length);
    if (kick) {
      if (kind === "beatbox") {
        const freq = 48 + tone.motion * 18;
        return Math.sin(TAU * freq * t) * Math.exp(-t * (2.4 - tone.color)) * amp;
      }
      if (kind === "drumsynth") {
        const freq = 70 + tone.color * 40;
        const sweep = freq * Math.exp(-t * (8 + tone.motion * 6));
        return Math.sin(TAU * sweep * t) * Math.exp(-t * 7) * amp * 0.9;
      }
      if (kind === "pads") {
        const click = n * Math.exp(-t * 50) * 0.4;
        return (Math.sin(TAU * 62 * t) * Math.exp(-t * 14) + click) * amp;
      }
      const sweep = (kind === "kit" ? 140 : 120) * Math.exp(-t * 9);
      const body = Math.sin(TAU * sweep * t) * Math.exp(-t * (kind === "kit" ? 6 : 8));
      const knock = n * Math.exp(-t * 40) * (kind === "kit" ? 0.35 : 0.18);
      return (body + knock) * amp;
    }
    if (snare) {
      const toneBody = Math.sin(TAU * (kind === "kit" ? 190 : 240) * t) * Math.exp(-t * 16);
      const noiseAmt = kind === "pads" ? 0.35 : kind === "beatbox" ? 0.7 : 0.55;
      const decay = kind === "pads" ? 22 : kind === "beatbox" ? 10 : 14;
      return (toneBody * (1 - noiseAmt) + n * bright * noiseAmt) * Math.exp(-t * decay) * amp;
    }
    if (clap) {
      const burst = t < 0.012 || (t > 0.018 && t < 0.03) || (t > 0.034 && t < 0.05) ? 1 : 0.25;
      return n * burst * Math.exp(-t * (kind === "pads" ? 28 : 16)) * amp * bright;
    }
    if (hat || open) {
      const decay = open ? (kind === "beatbox" ? 8 : 12) : kind === "pads" ? 40 : 28;
      const metal = Math.sin(TAU * (6000 + tone.color * 2500) * t) * 0.25;
      return (n * 0.7 + metal) * Math.exp(-t * decay) * amp * (open ? 0.45 : 0.35);
    }
    if (tom) {
      const base = (pitch >= 47 ? 180 : pitch >= 45 ? 140 : 100) * (kind === "beatbox" ? 0.7 : 1);
      const freq = base * Math.exp(-t * (kind === "drumsynth" ? 6 : 3));
      const decay = kind === "beatbox" ? 5 : kind === "pads" ? 16 : 9;
      return Math.sin(TAU * freq * t) * Math.exp(-t * decay) * amp * 0.8;
    }
    const decay = kind === "pads" ? 8 : 4;
    return n * Math.exp(-t * decay) * amp * 0.4 * bright;
  });
  return out;
}
