import type { SynthParams, Track } from "../shared/types";

export interface VoiceHandle {
  stop(when: number): void;
}

function midiToFreq(pitch: number): number {
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

export function playSynth(
  ctx: BaseAudioContext,
  dest: AudioNode,
  pitch: number,
  velocity: number,
  when: number,
  duration: number,
  params: SynthParams,
): VoiceHandle {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  osc.type = params.wave;
  osc.frequency.value = midiToFreq(pitch);
  osc.detune.value = params.detune;
  filter.type = "lowpass";
  filter.frequency.value = params.cutoff;
  filter.Q.value = params.resonance;
  const amp = Math.max(0.0001, (velocity / 127) * 0.28);
  const attack = Math.max(0.002, params.attack);
  const decay = Math.max(0.01, params.decay);
  const release = Math.max(0.02, params.release);
  const sustain = Math.max(0.0001, params.sustain * amp);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(amp, when + attack);
  gain.gain.exponentialRampToValueAtTime(sustain, when + attack + decay);
  const releaseAt = when + Math.max(attack + decay, duration);
  gain.gain.setValueAtTime(sustain, releaseAt);
  gain.gain.exponentialRampToValueAtTime(0.0001, releaseAt + release);
  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(releaseAt + release + 0.02);
  return {
    stop(at: number) {
      try {
        gain.gain.cancelScheduledValues(at);
        gain.gain.setTargetAtTime(0.0001, at, 0.02);
        osc.stop(at + 0.05);
      } catch { /* voice already ended */ }
    },
  };
}

function noiseBuffer(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

export function playDrum(
  ctx: BaseAudioContext,
  dest: AudioNode,
  pitch: number,
  velocity: number,
  when: number,
  tight: boolean,
): VoiceHandle {
  const amp = (velocity / 127) * (tight ? 0.9 : 0.75);
  const gain = ctx.createGain();
  gain.connect(dest);
  const sources: AudioScheduledSourceNode[] = [];

  const env = (peak: number, decay: number) => {
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), when + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);
  };

  if (pitch === 35 || pitch === 36) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(tight ? 150 : 130, when);
    osc.frequency.exponentialRampToValueAtTime(42, when + 0.12);
    osc.connect(gain);
    env(amp, tight ? 0.22 : 0.32);
    osc.start(when);
    osc.stop(when + 0.36);
    sources.push(osc);
  } else if (pitch === 38 || pitch === 40) {
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = 180;
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer(ctx, 0.25);
    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = 1200;
    osc.connect(gain);
    noise.connect(filter);
    filter.connect(gain);
    env(amp * 0.8, 0.18);
    osc.start(when);
    noise.start(when);
    osc.stop(when + 0.2);
    noise.stop(when + 0.2);
    sources.push(osc, noise);
  } else if (pitch === 39) {
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer(ctx, 0.2);
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1800;
    noise.connect(filter);
    filter.connect(gain);
    env(amp, 0.16);
    noise.start(when);
    noise.stop(when + 0.2);
    sources.push(noise);
  } else if (pitch === 42 || pitch === 44 || pitch === 46) {
    const noise = ctx.createBufferSource();
    const open = pitch === 46;
    noise.buffer = noiseBuffer(ctx, open ? 0.35 : 0.08);
    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = 7000;
    noise.connect(filter);
    filter.connect(gain);
    env(amp * 0.45, open ? 0.28 : 0.05);
    noise.start(when);
    noise.stop(when + (open ? 0.32 : 0.07));
    sources.push(noise);
  } else if (pitch >= 41 && pitch <= 50) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    const base = pitch >= 47 ? 180 : pitch >= 45 ? 140 : 110;
    osc.frequency.setValueAtTime(base, when);
    osc.frequency.exponentialRampToValueAtTime(base * 0.6, when + 0.18);
    osc.connect(gain);
    env(amp * 0.8, 0.22);
    osc.start(when);
    osc.stop(when + 0.26);
    sources.push(osc);
  } else {
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer(ctx, 0.8);
    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = 4000;
    noise.connect(filter);
    filter.connect(gain);
    env(amp * 0.5, 0.7);
    noise.start(when);
    noise.stop(when + 0.75);
    sources.push(noise);
  }

  return {
    stop(at: number) {
      gain.gain.setTargetAtTime(0.0001, at, 0.01);
      sources.forEach((source) => {
        try { source.stop(at + 0.02); } catch { /* already stopped */ }
      });
    },
  };
}

export function playSampler(
  ctx: BaseAudioContext,
  dest: AudioNode,
  buffer: AudioBuffer,
  pitch: number,
  root: number,
  velocity: number,
  when: number,
  duration: number,
): VoiceHandle {
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffer;
  source.playbackRate.value = Math.pow(2, (pitch - root) / 12);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, (velocity / 127) * 0.8), when + 0.005);
  gain.gain.setValueAtTime(Math.max(0.0001, (velocity / 127) * 0.7), when + duration);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + duration + 0.04);
  source.connect(gain);
  gain.connect(dest);
  source.start(when);
  source.stop(when + duration + 0.08);
  return {
    stop(at: number) {
      try { source.stop(at); } catch { /* already stopped */ }
    },
  };
}

export function playRendered(ctx: BaseAudioContext, dest: AudioNode, samples: Float32Array, when: number): VoiceHandle {
  const buffer = ctx.createBuffer(1, Math.max(1, samples.length), ctx.sampleRate);
  const channel = new Float32Array(samples.length);
  channel.set(samples);
  buffer.copyToChannel(channel, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(dest);
  source.start(when);
  return {
    stop(at: number) {
      try { source.stop(at); } catch { /* already stopped */ }
    },
  };
}

export function playClick(ctx: BaseAudioContext, dest: AudioNode, when: number, accent: boolean): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1400 : 900;
  gain.gain.setValueAtTime(accent ? 0.18 : 0.1, when);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + 0.06);
}

export function instrumentOf(track: Track): Track["instrument"] {
  return track.instrument;
}
