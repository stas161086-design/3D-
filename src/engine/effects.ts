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

function gateCurve(threshold: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(256 * 4));
  const cut = Math.max(0.001, threshold);
  for (let i = 0; i < 256; i++) {
    const x = (i * 2) / 255 - 1;
    curve[i] = Math.abs(x) < cut ? 0 : x;
  }
  return curve;
}

function crushCurve(bits: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(256 * 4));
  const steps = Math.max(2, Math.pow(2, Math.round(bits)));
  for (let i = 0; i < 256; i++) {
    const x = (i * 2) / 255 - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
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
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    input.connect(hp);
    hp.connect(low);
    low.connect(mid);
    mid.connect(high);
    high.connect(lp);
    lp.connect(output);
    nodes.push(hp, low, mid, high, lp);
    const update = (next: EffectSlot) => {
      hp.frequency.value = next.params.hp ?? 20;
      low.gain.value = next.params.low ?? 0;
      mid.gain.value = next.params.mid ?? 0;
      mid.frequency.value = next.params.midFreq ?? 1000;
      high.gain.value = next.params.high ?? 0;
      lp.frequency.value = next.params.lp ?? 18000;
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

  if (slot.type === "gate") {
    const shaper = ctx.createWaveShaper();
    input.connect(shaper);
    shaper.connect(output);
    nodes.push(shaper);
    const update = (next: EffectSlot) => { shaper.curve = gateCurve(next.params.threshold ?? 0.04); };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "deesser") {
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    const high = ctx.createBiquadFilter();
    high.type = "highpass";
    const comp = ctx.createDynamicsCompressor();
    input.connect(low);
    input.connect(high);
    high.connect(comp);
    low.connect(output);
    comp.connect(output);
    nodes.push(low, high, comp);
    const update = (next: EffectSlot) => {
      const freq = next.params.freq ?? 5500;
      low.frequency.value = freq;
      high.frequency.value = freq;
      comp.threshold.value = next.params.threshold ?? -22;
      comp.ratio.value = 8;
      comp.attack.value = 0.002;
      comp.release.value = 0.08;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "flanger" || slot.type === "tape") {
    const delay = ctx.createDelay(1);
    const feedback = ctx.createGain();
    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    lfo.start();
    lfo.connect(depth);
    depth.connect(delay.delayTime);
    input.connect(dry);
    input.connect(delay);
    delay.connect(tone);
    tone.connect(feedback);
    feedback.connect(delay);
    tone.connect(wet);
    dry.connect(output);
    wet.connect(output);
    nodes.push(delay, feedback, tone, lfo, depth, dry, wet);
    const update = (next: EffectSlot) => {
      const tape = next.type === "tape";
      delay.delayTime.value = tape ? (next.params.time ?? 0.32) : 0.003;
      feedback.gain.value = Math.min(0.8, next.params.feedback ?? 0.35);
      tone.frequency.value = tape ? (next.params.tone ?? 2800) : 8000;
      lfo.frequency.value = tape ? 0.35 : (next.params.rate ?? 0.25);
      depth.gain.value = tape ? 0.0015 : (next.params.depth ?? 0.002);
      const mix = next.params.mix ?? 0.35;
      dry.gain.value = 1 - mix * 0.45;
      wet.gain.value = mix;
    };
    update(slot);
    return {
      input, output, update,
      dispose: () => {
        try { lfo.stop(); } catch { /* already stopped */ }
        nodes.forEach((node) => node.disconnect());
      },
    };
  }

  if (slot.type === "phaser") {
    const filters = [0, 1, 2, 3].map(() => {
      const filter = ctx.createBiquadFilter();
      filter.type = "allpass";
      filter.frequency.value = 800;
      return filter;
    });
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    lfo.start();
    lfo.connect(depth);
    input.connect(filters[0]);
    filters.forEach((filter, index) => {
      depth.connect(filter.frequency);
      if (index < filters.length - 1) filter.connect(filters[index + 1]);
    });
    filters[filters.length - 1].connect(wet);
    input.connect(dry);
    dry.connect(output);
    wet.connect(output);
    nodes.push(...filters, lfo, depth, dry, wet);
    const update = (next: EffectSlot) => {
      lfo.frequency.value = next.params.rate ?? 0.4;
      depth.gain.value = next.params.depth ?? 600;
      const mix = next.params.mix ?? 0.45;
      dry.gain.value = 1 - mix * 0.4;
      wet.gain.value = mix;
    };
    update(slot);
    return {
      input, output, update,
      dispose: () => {
        try { lfo.stop(); } catch { /* already stopped */ }
        nodes.forEach((node) => node.disconnect());
      },
    };
  }

  if (slot.type === "bitcrush") {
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
      shaper.curve = crushCurve(next.params.bits ?? 6);
      const mix = next.params.mix ?? 0.7;
      dry.gain.value = 1 - mix;
      wet.gain.value = mix;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "saturate" || slot.type === "amp") {
    const shaper = ctx.createWaveShaper();
    const tone = ctx.createBiquadFilter();
    tone.type = slot.type === "amp" ? "lowpass" : "highshelf";
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    input.connect(dry);
    input.connect(shaper);
    shaper.connect(tone);
    tone.connect(wet);
    dry.connect(output);
    wet.connect(output);
    nodes.push(shaper, tone, dry, wet);
    const update = (next: EffectSlot) => {
      shaper.curve = distortionCurve(next.params.drive ?? 0.4);
      if (next.type === "amp") tone.frequency.value = 1800 + (next.params.tone ?? 0.5) * 4200;
      else {
        tone.frequency.value = 3200;
        tone.gain.value = ((next.params.tone ?? 0.55) - 0.5) * 10;
      }
      const mix = next.params.mix ?? 0.75;
      dry.gain.value = 1 - mix * 0.7;
      wet.gain.value = mix;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
  }

  if (slot.type === "autofilter") {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    lfo.start();
    lfo.connect(depth);
    depth.connect(filter.frequency);
    input.connect(filter);
    filter.connect(output);
    nodes.push(filter, lfo, depth);
    const update = (next: EffectSlot) => {
      filter.frequency.value = next.params.cutoff ?? 700;
      filter.Q.value = next.params.resonance ?? 4;
      lfo.frequency.value = next.params.rate ?? 0.6;
      depth.gain.value = next.params.depth ?? 900;
    };
    update(slot);
    return {
      input, output, update,
      dispose: () => {
        try { lfo.stop(); } catch { /* already stopped */ }
        nodes.forEach((node) => node.disconnect());
      },
    };
  }

  if (slot.type === "width") {
    const splitter = ctx.createChannelSplitter(2);
    const midL = ctx.createGain();
    const midR = ctx.createGain();
    const sideL = ctx.createGain();
    const invert = ctx.createGain();
    const sideFromRight = ctx.createGain();
    const widthL = ctx.createGain();
    const widthR = ctx.createGain();
    const sumL = ctx.createGain();
    const sumR = ctx.createGain();
    const outMerge = ctx.createChannelMerger(2);
    midL.gain.value = 0.5;
    midR.gain.value = 0.5;
    invert.gain.value = -1;
    input.connect(splitter);
    splitter.connect(midL, 0);
    splitter.connect(midR, 1);
    splitter.connect(sideL, 0);
    splitter.connect(invert, 1);
    invert.connect(sideFromRight);
    midL.connect(sumL);
    midR.connect(sumL);
    midL.connect(sumR);
    midR.connect(sumR);
    sideL.connect(widthL);
    sideFromRight.connect(widthL);
    sideL.connect(widthR);
    sideFromRight.connect(widthR);
    widthL.connect(sumL);
    widthR.connect(sumR);
    sumL.connect(outMerge, 0, 0);
    sumR.connect(outMerge, 0, 1);
    outMerge.connect(output);
    nodes.push(splitter, midL, midR, sideL, invert, sideFromRight, widthL, widthR, sumL, sumR, outMerge);
    const update = (next: EffectSlot) => {
      const width = next.params.width ?? 1.2;
      widthL.gain.value = width * 0.5;
      widthR.gain.value = -width * 0.5;
    };
    update(slot);
    return { input, output, update, dispose: () => nodes.forEach((node) => node.disconnect()) };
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
