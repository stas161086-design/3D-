import type { EffectSlot } from "../shared/types";

export interface EffectNode {
  input: AudioNode;
  output: AudioNode;
  update(slot: EffectSlot): void;
  dispose(): void;
}

function impulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.2);
    }
  }
  return buffer;
}

function distortionCurve(drive: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(256 * 4));
  const amount = 1 + drive * 24;
  for (let i = 0; i < 256; i++) {
    const x = (i * 2) / 255 - 1;
    curve[i] = Math.tanh(x * amount);
  }
  return curve;
}

export function createEffect(ctx: BaseAudioContext, slot: EffectSlot): EffectNode {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const nodes: AudioNode[] = [input, output];

  if (slot.type === "vst") {
    input.connect(output);
    return { input, output, update: () => undefined, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "eq") {
    const low = ctx.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 180;
    const mid = ctx.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = slot.params.midFreq ?? 1000;
    mid.Q.value = 0.9;
    const high = ctx.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 4500;
    input.connect(low);
    low.connect(mid);
    mid.connect(high);
    high.connect(output);
    nodes.push(low, mid, high);
    const update = (next: EffectSlot) => {
      low.gain.value = next.params.low ?? 0;
      mid.gain.value = next.params.mid ?? 0;
      mid.frequency.value = next.params.midFreq ?? 1000;
      high.gain.value = next.params.high ?? 0;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "compressor" || slot.type === "limiter") {
    const comp = ctx.createDynamicsCompressor();
    input.connect(comp);
    comp.connect(output);
    nodes.push(comp);
    const update = (next: EffectSlot) => {
      comp.threshold.value = next.params.threshold ?? (next.type === "limiter" ? -1.5 : -18);
      comp.ratio.value = next.type === "limiter" ? 20 : (next.params.ratio ?? 3);
      comp.attack.value = next.params.attack ?? 0.005;
      comp.release.value = next.params.release ?? 0.12;
      comp.knee.value = next.type === "limiter" ? 0 : 8;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "reverb") {
    const convolver = ctx.createConvolver();
    convolver.buffer = impulse(ctx, slot.params.decay ?? 1.6);
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    input.connect(dry);
    input.connect(convolver);
    convolver.connect(wet);
    dry.connect(output);
    wet.connect(output);
    nodes.push(convolver, dry, wet);
    let decay = slot.params.decay ?? 1.6;
    const update = (next: EffectSlot) => {
      const mix = next.params.mix ?? 0.28;
      dry.gain.value = 1 - mix * 0.65;
      wet.gain.value = mix;
      const nextDecay = next.params.decay ?? 1.6;
      if (Math.abs(nextDecay - decay) > 0.15) {
        decay = nextDecay;
        convolver.buffer = impulse(ctx, decay);
      }
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "delay") {
    const delay = ctx.createDelay(2);
    const feedback = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    input.connect(dry);
    input.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    dry.connect(output);
    wet.connect(output);
    nodes.push(delay, feedback, dry, wet);
    const update = (next: EffectSlot) => {
      delay.delayTime.value = next.params.time ?? 0.28;
      feedback.gain.value = Math.min(0.85, next.params.feedback ?? 0.32);
      const mix = next.params.mix ?? 0.25;
      dry.gain.value = 1 - mix * 0.4;
      wet.gain.value = mix;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "chorus") {
    const delay = ctx.createDelay(0.05);
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    lfo.type = "sine";
    lfo.start();
    lfo.connect(depth);
    depth.connect(delay.delayTime);
    input.connect(dry);
    input.connect(delay);
    delay.connect(wet);
    dry.connect(output);
    wet.connect(output);
    nodes.push(delay, lfo, depth, dry, wet);
    const update = (next: EffectSlot) => {
      lfo.frequency.value = next.params.rate ?? 0.8;
      depth.gain.value = next.params.depth ?? 0.004;
      delay.delayTime.value = 0.012;
      const mix = next.params.mix ?? 0.35;
      dry.gain.value = 1 - mix * 0.4;
      wet.gain.value = mix;
    };
    update(slot);
    return {
      input,
      output,
      update,
      dispose: () => {
        try { lfo.stop(); } catch { /* already stopped */ }
        nodes.forEach((node) => node.disconnect());
      },
    };
  }

  const shaper = ctx.createWaveShaper();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  input.connect(dry);
  input.connect(shaper);
  shaper.connect(wet);
  dry.connect(output);
  wet.connect(output);
  nodes.push(shaper, dry, wet);
  const update = (next: EffectSlot) => {
    shaper.curve = distortionCurve(next.params.drive ?? 0.35);
    const mix = next.params.mix ?? 0.4;
    dry.gain.value = 1 - mix;
    wet.gain.value = mix;
  };
  update(slot);
  return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
}
