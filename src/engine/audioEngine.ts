import { bufferFromWav } from "./buffers";
import { createEffect, type EffectNode } from "./effects";
import { isDrumKind, needsSample, renderDrum, renderTone } from "./tones";
import { playClick, playDrum, playRendered, playSampler, playSynth, type VoiceHandle } from "./voices";
import { cycleWindows, displayTick, linearTick } from "../core/clock";
import { channelLevel, graphKey } from "../core/mixPlan";
import { normalizeEngineSettings } from "../core/settings";
import { pruneVoices, voicesSoundingAt, voicesToSteal } from "../core/voicePool";
import { expandMidiNotes } from "../shared/midiFx";
import { projectDuration, trackAudible } from "../shared/project";
import { PPQ, secondsToTicks, ticksToSeconds } from "../shared/time";
import type { EffectSlot, Project, Region, Track } from "../shared/types";
import { encodeWav } from "../shared/wav";

interface ChannelGraph {
  input: GainNode;
  inserts: EffectNode[];
  insertIds: string[];
  volume: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode;
  sendGains: Map<string, GainNode>;
}

export interface EngineStatus {
  sampleRate: number;
  voices: number;
  polyphony: number;
  lookaheadMs: number;
  rebuilds: number;
  playing: boolean;
}

interface ScheduledVoice {
  handle: VoiceHandle;
  start: number;
  end: number;
}

export interface EngineMeters {
  tracks: Record<string, number>;
  auxes: Record<string, number>;
  master: number;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private project: Project | null = null;
  private masterGain: GainNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private channels = new Map<string, ChannelGraph>();
  private auxChannels = new Map<string, ChannelGraph>();
  private samplerBuffers = new Map<string, AudioBuffer>();
  private audioBuffers = new Map<string, AudioBuffer>();
  private playing = false;
  private recording = false;
  private metronome = false;
  private startCtxTime = 0;
  private startTick = 0;
  private timer: number | null = null;
  private scheduledUntil = 0;
  private voices: ScheduledVoice[] = [];
  private liveRegions: { trackId: string; region: Region; startedAt: number }[] = [];
  private scheduledAudio = new Set<string>();
  private media: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private recordStartedTick = 0;
  private vstWav = new Map<string, string>();
  private vstSources: AudioBufferSourceNode[] = [];
  private outputMuted = false;
  private builtKey: string | null = null;
  private rebuilds = 0;
  private masterInserts: EffectNode[] = [];
  private masterInsertIds: string[] = [];
  onEnded: (() => void) | null = null;

  setOutputMuted(muted: boolean): void {
    this.outputMuted = muted;
    this.applyMasterGain();
  }

  private applyMasterGain(): void {
    if (!this.masterGain || !this.project) return;
    this.masterGain.gain.value = this.outputMuted ? 0 : this.project.master.volume;
  }

  setVstRenders(renders: Map<string, string>): void {
    this.vstWav = renders;
  }

  clearVstRenders(): void {
    this.vstWav.clear();
  }

  async ensure(): Promise<AudioContext> {
    const sampleRate = this.project ? normalizeEngineSettings(this.project.engine).sampleRate : 44100;
    if (this.ctx && !this.playing && this.ctx.sampleRate !== sampleRate) {
      await this.ctx.close();
      this.ctx = null;
      this.builtKey = null;
      this.samplerBuffers.clear();
      this.audioBuffers.clear();
    }
    if (!this.ctx) this.ctx = new AudioContext({ sampleRate });
    if (this.ctx.state === "suspended") await this.ctx.resume();
    return this.ctx;
  }

  status(): EngineStatus {
    const settings = normalizeEngineSettings(this.project?.engine);
    return {
      sampleRate: this.ctx?.sampleRate ?? settings.sampleRate,
      voices: voicesSoundingAt(this.voices, this.ctx?.currentTime ?? 0).length,
      polyphony: settings.polyphony,
      lookaheadMs: settings.lookaheadMs,
      rebuilds: this.rebuilds,
      playing: this.playing,
    };
  }

  get currentTime(): number {
    return this.ctx?.currentTime ?? 0;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  linearTicks(project: Project): number {
    if (!this.playing || !this.ctx) return this.startTick;
    return linearTick(this.startTick, this.ctx.currentTime - this.startCtxTime, project.tempo);
  }

  positionTicks(project: Project): number {
    return displayTick(this.linearTicks(project), project.cycle);
  }

  async setProject(project: Project): Promise<void> {
    await this.sync(project);
  }

  async sync(project: Project): Promise<void> {
    project.engine = normalizeEngineSettings(project.engine);
    this.project = project;
    const ctx = await this.ensure();
    await this.preload(project, ctx);
    const key = graphKey(project, this.vstWav.keys());
    if (key !== this.builtKey || !this.masterGain || this.channels.size !== project.tracks.length) {
      this.rebuild(project);
      this.builtKey = key;
      this.rebuilds += 1;
    } else {
      this.applyMix(project);
    }
  }

  setMetronome(on: boolean): void {
    this.metronome = on;
  }

  private midiOut: MIDIOutput | null = null;

  private async ensureMidiOut(): Promise<void> {
    if (this.midiOut || typeof navigator === "undefined" || !navigator.requestMIDIAccess) return;
    try {
      const access = await navigator.requestMIDIAccess();
      this.midiOut = [...access.outputs.values()][0] ?? null;
    } catch {
      this.midiOut = null;
    }
  }

  private sendExternal(pitch: number, velocity: number, when: number, duration: number): void {
    void this.ensureMidiOut().then(() => {
      if (!this.midiOut || !this.ctx) return;
      const start = performance.now() + Math.max(0, when - this.ctx.currentTime) * 1000;
      this.midiOut.send([0x90, pitch, Math.max(1, Math.min(127, velocity))], start);
      this.midiOut.send([0x80, pitch, 0], start + duration * 1000);
    });
  }

  async play(project: Project, fromTick: number): Promise<void> {
    await this.sync(project);
    if (!this.ctx) return;
    this.stopVoices();
    this.playing = true;
    this.startTick = fromTick;
    this.startCtxTime = this.ctx.currentTime + 0.04;
    this.scheduledUntil = fromTick;
    this.scheduledAudio.clear();
    this.scheduleAhead(project);
    if (this.timer != null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      if (!this.project || !this.playing) return;
      this.scheduleAhead(this.project);
      const pos = this.linearTicks(this.project);
      if (!this.project.cycle.enabled && pos >= projectDuration(this.project) + PPQ) {
        this.stop();
        this.onEnded?.();
      }
    }, 25);
  }

  stop(): void {
    this.playing = false;
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.stopVoices();
    this.liveRegions = [];
  }

  async playPreviewWav(track: Track, wavBase64: string): Promise<void> {
    const ctx = await this.ensure();
    const channel = this.channels.get(track.id);
    if (!channel) return;
    const buffer = await bufferFromWav(ctx, wavBase64);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(channel.input);
    source.start();
  }

  async renderTrackDry(project: Project, track: Track, seconds: number, sampleRate: number): Promise<Uint8Array> {
    const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(seconds * sampleRate)), sampleRate);
    await this.preload(project, offline);
    const input = offline.createGain();
    input.connect(offline.destination);
    await this.renderTrackOffline(offline, project, track, input);
    const rendered = await offline.startRendering();
    return encodeWav({
      sampleRate,
      channels: 2,
      samples: [rendered.getChannelData(0), rendered.getChannelData(1)],
    });
  }

  seek(tick: number): void {
    this.startTick = Math.max(0, tick);
    if (this.playing && this.project) {
      void this.play(this.project, this.startTick);
    }
  }

  meters(): EngineMeters {
    const read = (analyser: AnalyserNode | null): number => {
      if (!analyser) return 0;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const value of data) peak = Math.max(peak, Math.abs(value - 128) / 128);
      return peak;
    };
    const tracks: Record<string, number> = {};
    const auxes: Record<string, number> = {};
    this.channels.forEach((channel, id) => { tracks[id] = read(channel.analyser); });
    this.auxChannels.forEach((channel, id) => { auxes[id] = read(channel.analyser); });
    return { tracks, auxes, master: read(this.masterAnalyser) };
  }

  previewNote(track: Track, pitch: number, velocity = 100): void {
    if (!this.ctx || !this.project) return;
    const channel = this.channels.get(track.id);
    if (!channel) return;
    const preview = expandMidiNotes([{ id: "preview", pitch, start: 0, length: 168, velocity }], track.midiFx);
    for (const note of preview) this.trigger(this.ctx, track, note.pitch, note.velocity, this.ctx.currentTime, 0.35, channel.input);
  }

  launchLive(track: Track, region: Region, project: Project): void {
    this.liveRegions = this.liveRegions.filter((item) => item.trackId !== track.id);
    const tick = this.positionTicks(project);
    const bar = PPQ * project.beatsPerBar;
    const start = Math.ceil((tick + 1) / bar) * bar;
    this.liveRegions.push({ trackId: track.id, region, startedAt: start });
  }

  stopLive(trackId: string): void {
    this.liveRegions = this.liveRegions.filter((item) => item.trackId !== trackId);
  }

  async startAudioRecord(): Promise<void> {
    const ctx = await this.ensure();
    this.media = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.recordedChunks = [];
    this.recorder = new MediaRecorder(this.media);
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.recordedChunks.push(event.data);
    };
    this.recorder.start();
    this.recording = true;
    this.recordStartedTick = this.startTick;
    void ctx;
  }

  async stopAudioRecord(): Promise<{ wavBase64: string; sampleRate: number; duration: number } | null> {
    if (!this.recorder) return null;
    const recorder = this.recorder;
    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(this.recordedChunks, { type: recorder.mimeType }));
      recorder.stop();
    });
    this.media?.getTracks().forEach((track) => track.stop());
    this.media = null;
    this.recorder = null;
    this.recording = false;
    const ctx = await this.ensure();
    const array = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(array.slice(0));
    const samples = [decoded.getChannelData(0)];
    if (decoded.numberOfChannels > 1) samples.push(decoded.getChannelData(1));
    else samples.push(decoded.getChannelData(0).slice());
    const wav = encodeWav({ sampleRate: decoded.sampleRate, channels: 2, samples });
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < wav.length; i += chunk) binary += String.fromCharCode(...wav.subarray(i, i + chunk));
    return { wavBase64: btoa(binary), sampleRate: decoded.sampleRate, duration: decoded.duration };
  }

  getRecordStartTick(): number {
    return this.recordStartedTick;
  }

  markRecordStart(tick: number): void {
    this.recordStartedTick = tick;
  }

  async bounce(project: Project): Promise<Uint8Array> {
    const durationTicks = projectDuration(project);
    const seconds = ticksToSeconds(durationTicks, project.tempo) + 1.2;
    const sampleRate = normalizeEngineSettings(project.engine).sampleRate;
    const offline = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
    await this.preload(project, offline);
    const master = offline.createGain();
    master.gain.value = project.master.volume;
    let masterOut: AudioNode = master;
    for (const slot of project.master.inserts) {
      if (!slot.enabled) continue;
      const fx = createEffect(offline, slot);
      masterOut.connect(fx.input);
      masterOut = fx.output;
    }
    const limiter = offline.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.ratio.value = 12;
    masterOut.connect(limiter);
    limiter.connect(offline.destination);

    const auxInputs = new Map<string, GainNode>();
    for (const aux of project.auxes) {
      const input = offline.createGain();
      const rendered = this.chainOffline(offline, input, aux.inserts, aux.volume, aux.pan, aux.mute);
      rendered.connect(master);
      auxInputs.set(aux.id, input);
    }

    for (const track of project.tracks) {
      if (!trackAudible(project, track)) continue;
      const input = offline.createGain();
      const vstWav = this.vstWav.get(track.id);
      const rendered = this.chainOffline(offline, input, vstWav ? [] : track.inserts, track.volume, track.pan, false);
      rendered.connect(master);
      for (const send of track.sends) {
        const aux = auxInputs.get(send.auxId);
        if (!aux || send.amount <= 0) continue;
        const sendGain = offline.createGain();
        sendGain.gain.value = send.amount;
        rendered.connect(sendGain);
        sendGain.connect(aux);
      }
      if (vstWav) await this.scheduleBuffer(offline, vstWav, input, 0, 0);
      else await this.renderTrackOffline(offline, project, track, input);
    }

    const rendered = await offline.startRendering();
    return encodeWav({
      sampleRate,
      channels: 2,
      samples: [rendered.getChannelData(0), rendered.getChannelData(1)],
    });
  }

  async bounceTrack(project: Project, trackId: string): Promise<string> {
    const track = project.tracks.find((item) => item.id === trackId);
    if (!track) throw new Error("Track missing");
    const solo: Project = {
      ...project,
      tracks: project.tracks.map((item) => ({ ...item, solo: item.id === trackId, mute: item.id !== trackId })),
      master: { ...project.master, inserts: [] },
    };
    const wav = await this.bounce(solo);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < wav.length; i += chunk) binary += String.fromCharCode(...wav.subarray(i, i + chunk));
    return btoa(binary);
  }

  private chainOffline(
    ctx: BaseAudioContext,
    input: GainNode,
    inserts: EffectSlot[],
    volume: number,
    pan: number,
    mute: boolean,
  ): AudioNode {
    let node: AudioNode = input;
    for (const slot of inserts.slice(0, 8)) {
      if (!slot.enabled) continue;
      const fx = createEffect(ctx, slot);
      node.connect(fx.input);
      node = fx.output;
    }
    const gain = ctx.createGain();
    gain.gain.value = mute ? 0 : volume;
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    node.connect(gain);
    gain.connect(panner);
    return panner;
  }

  private async renderTrackOffline(ctx: OfflineAudioContext, project: Project, track: Track, dest: AudioNode): Promise<void> {
    for (const region of track.regions) {
      const loops = Math.max(1, region.loopCount);
      for (let loop = 0; loop < loops; loop++) {
        const regionStart = region.start + loop * region.length;
        if (track.type === "audio" && region.audio) {
          await this.scheduleAudio(ctx, region, regionStart, project.tempo, dest, 0);
        } else {
          for (const note of expandMidiNotes(region.notes, track.midiFx)) {
            if (note.start >= region.length) continue;
            const when = ticksToSeconds(regionStart + note.start, project.tempo);
            const dur = ticksToSeconds(Math.min(note.length, region.length - note.start), project.tempo);
            this.trigger(ctx, track, note.pitch, note.velocity, when, dur, dest);
          }
        }
      }
    }
  }

  private async preload(project: Project, ctx: BaseAudioContext): Promise<void> {
    for (const track of project.tracks) {
      if (track.samplerWav) this.samplerBuffers.set(track.id, await bufferFromWav(ctx, track.samplerWav));
      for (const region of track.regions) {
        if (region.audio?.wavBase64) {
          this.audioBuffers.set(region.id, await bufferFromWav(ctx, region.audio.wavBase64));
        }
      }
    }
  }

  private rebuild(project: Project): void {
    if (!this.ctx) return;
    this.channels.forEach((channel) => this.disposeChannel(channel));
    this.auxChannels.forEach((channel) => this.disposeChannel(channel));
    this.channels.clear();
    this.auxChannels.clear();
    this.masterGain?.disconnect();

    this.masterGain = this.ctx.createGain();
    this.applyMasterGain();
    this.masterAnalyser = this.ctx.createAnalyser();
    this.masterAnalyser.fftSize = 512;
    this.masterInserts.forEach((fx) => fx.dispose());
    this.masterInserts = [];
    this.masterInsertIds = [];
    let masterNode: AudioNode = this.masterGain;
    for (const slot of project.master.inserts.slice(0, 8)) {
      if (!slot.enabled) continue;
      const fx = createEffect(this.ctx, slot);
      masterNode.connect(fx.input);
      masterNode = fx.output;
      this.masterInserts.push(fx);
      this.masterInsertIds.push(slot.id);
    }
    masterNode.connect(this.masterAnalyser);
    this.masterAnalyser.connect(this.ctx.destination);

    for (const aux of project.auxes) {
      const graph = this.makeChannel(aux.inserts, aux.volume, aux.pan, aux.mute);
      graph.panner.connect(this.masterGain);
      this.auxChannels.set(aux.id, graph);
    }

    for (const track of project.tracks) {
      const graph = this.makeChannel(this.vstWav.has(track.id) ? [] : track.inserts, channelLevel(project, track), track.pan, false);
      graph.panner.connect(this.masterGain);
      for (const send of track.sends) {
        const aux = this.auxChannels.get(send.auxId);
        if (!aux) continue;
        const sendGain = this.ctx.createGain();
        sendGain.gain.value = send.amount;
        graph.panner.connect(sendGain);
        sendGain.connect(aux.input);
        graph.sendGains.set(send.auxId, sendGain);
      }
      this.channels.set(track.id, graph);
      this.applyAutomation(project, track, graph);
    }
  }

  private makeChannel(inserts: EffectSlot[], volume: number, pan: number, mute: boolean): ChannelGraph {
    const ctx = this.ctx!;
    const input = ctx.createGain();
    let node: AudioNode = input;
    const built: EffectNode[] = [];
    for (const slot of inserts.slice(0, 8)) {
      if (!slot.enabled) continue;
      const fx = createEffect(ctx, slot);
      node.connect(fx.input);
      node = fx.output;
      built.push(fx);
    }
    const volumeNode = ctx.createGain();
    volumeNode.gain.value = mute ? 0 : volume;
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    node.connect(volumeNode);
    volumeNode.connect(panner);
    panner.connect(analyser);
    return {
      input,
      inserts: built,
      insertIds: inserts.slice(0, 8).filter((slot) => slot.enabled).map((slot) => slot.id),
      volume: volumeNode,
      panner,
      analyser,
      sendGains: new Map(),
    };
  }

  private applyMix(project: Project): void {
    if (!this.ctx || !this.masterGain) return;
    this.applyMasterGain();
    project.master.inserts.slice(0, 8).filter((slot) => slot.enabled).forEach((slot, index) => {
      if (this.masterInsertIds[index] === slot.id) this.masterInserts[index]?.update(slot);
    });
    for (const aux of project.auxes) {
      const graph = this.auxChannels.get(aux.id);
      if (!graph) continue;
      graph.volume.gain.setTargetAtTime(aux.mute ? 0 : aux.volume, this.ctx.currentTime, 0.01);
      graph.panner.pan.setTargetAtTime(aux.pan, this.ctx.currentTime, 0.01);
      aux.inserts.slice(0, 8).filter((slot) => slot.enabled).forEach((slot, index) => {
        if (graph.insertIds[index] === slot.id) graph.inserts[index]?.update(slot);
      });
    }
    for (const track of project.tracks) {
      const graph = this.channels.get(track.id);
      if (!graph) continue;
      if (!this.playing || track.automationVolume.length === 0) {
        graph.volume.gain.setTargetAtTime(channelLevel(project, track), this.ctx.currentTime, 0.01);
      }
      if (!this.playing || track.automationPan.length === 0) {
        graph.panner.pan.setTargetAtTime(track.pan, this.ctx.currentTime, 0.01);
      }
      for (const send of track.sends) {
        const gain = graph.sendGains.get(send.auxId);
        if (gain) gain.gain.setTargetAtTime(send.amount, this.ctx.currentTime, 0.01);
      }
      const inserts = this.vstWav.has(track.id) ? [] : track.inserts;
      inserts.slice(0, 8).filter((slot) => slot.enabled).forEach((slot, index) => {
        if (graph.insertIds[index] === slot.id) graph.inserts[index]?.update(slot);
      });
      if (this.playing) this.applyAutomation(project, track, graph);
    }
  }

  private applyAutomation(project: Project, track: Track, graph: ChannelGraph): void {
    if (!this.ctx || !this.playing) return;
    const nowTick = this.positionTicks(project);
    const apply = (points: { tick: number; value: number }[], param: AudioParam, fallback: number) => {
      if (points.length === 0) {
        param.setTargetAtTime(fallback, this.ctx!.currentTime, 0.02);
        return;
      }
      const sorted = [...points].sort((a, b) => a.tick - b.tick);
      let value = sorted[0].value;
      for (const point of sorted) {
        if (point.tick <= nowTick) value = point.value;
      }
      param.setTargetAtTime(value, this.ctx!.currentTime, 0.03);
    };
    if (trackAudible(project, track)) apply(track.automationVolume, graph.volume.gain, track.volume);
    apply(track.automationPan, graph.panner.pan, track.pan);
  }

  private scheduleAhead(project: Project): void {
    if (!this.ctx || !this.playing) return;
    const lookahead = normalizeEngineSettings(project.engine).lookaheadMs / 1000;
    const horizon = this.linearTicks(project) + secondsToTicks(lookahead, project.tempo);
    const from = this.scheduledUntil;
    const to = Math.max(from, horizon);
    this.scheduleRange(project, from, to);
    this.scheduledUntil = to;
    this.voices = pruneVoices(this.voices, this.ctx.currentTime);
    for (const track of project.tracks) {
      const graph = this.channels.get(track.id);
      if (graph) this.applyAutomation(project, track, graph);
    }
  }

  private scheduleRange(project: Project, from: number, to: number): void {
    if (!this.ctx) return;
    const windows = cycleWindows(project.cycle, from, to);

    for (const window of windows) {
      if (this.metronome) this.scheduleClicks(project, window.start, window.end, window.shift);
      for (const track of project.tracks) {
        if (!trackAudible(project, track)) continue;
        const graph = this.channels.get(track.id);
        if (!graph) continue;
        if (this.vstWav.has(track.id)) {
          this.scheduleVstTrack(project, track, graph.input);
          continue;
        }
        for (const region of track.regions) this.scheduleRegion(project, track, region, window.start, window.end, window.shift, graph.input);
      }
      for (const live of this.liveRegions) {
        const track = project.tracks.find((item) => item.id === live.trackId);
        const graph = track ? this.channels.get(track.id) : undefined;
        if (!track || !graph || !trackAudible(project, track)) continue;
        if (this.vstWav.has(track.id)) continue;
        const looped = { ...live.region, start: live.startedAt, loopCount: 64 };
        this.scheduleRegion(project, track, looped, window.start, window.end, window.shift, graph.input);
      }
    }
  }

  private scheduleClicks(project: Project, from: number, to: number, shift: number): void {
    if (!this.ctx || !this.masterGain) return;
    const beat = PPQ;
    let tick = Math.ceil(from / beat) * beat;
    while (tick < to) {
      const when = this.startCtxTime + ticksToSeconds(tick + shift - this.startTick, project.tempo);
      if (when >= this.ctx.currentTime - 0.01) {
        playClick(this.ctx, this.masterGain, Math.max(when, this.ctx.currentTime), tick % (PPQ * project.beatsPerBar) === 0);
      }
      tick += beat;
    }
  }

  private scheduleRegion(
    project: Project,
    track: Track,
    region: Region,
    from: number,
    to: number,
    shift: number,
    dest: AudioNode,
  ): void {
    if (!this.ctx) return;
    const loops = Math.max(1, region.loopCount);
    for (let loop = 0; loop < loops; loop++) {
      const origin = region.start + loop * region.length;
      const regionEnd = origin + region.length;
      if (regionEnd <= from || origin >= to) continue;
      if (track.type === "audio" && region.audio) {
        const key = `${region.id}:${origin}:${shift}:${from < origin ? "pre" : "in"}`;
        const startsHere = origin >= from && origin < to;
        const alreadyInside = from <= this.startTick + 1 && origin < from && origin + region.length > from;
        if ((startsHere || alreadyInside) && !this.scheduledAudio.has(key)) {
          this.scheduledAudio.add(key);
          const timeBase = this.startCtxTime - ticksToSeconds(this.startTick, project.tempo) + ticksToSeconds(shift, project.tempo);
          void this.scheduleAudio(this.ctx, region, origin, project.tempo, dest, timeBase);
        }
      } else {
        for (const note of expandMidiNotes(region.notes, track.midiFx)) {
          const abs = origin + note.start;
          if (abs < from || abs >= to || note.start >= region.length) continue;
          const when = this.startCtxTime + ticksToSeconds(abs + shift - this.startTick, project.tempo);
          if (when < this.ctx.currentTime - 0.02) continue;
          const dur = ticksToSeconds(note.length, project.tempo);
          this.trigger(this.ctx, track, note.pitch, note.velocity, when, dur, dest);
        }
      }
    }
  }

  private scheduleVstTrack(project: Project, track: Track, dest: AudioNode): void {
    if (!this.ctx) return;
    const wav = this.vstWav.get(track.id);
    if (!wav) return;
    const key = `vst:${track.id}:${this.startCtxTime}`;
    if (this.scheduledAudio.has(key)) return;
    this.scheduledAudio.add(key);
    void this.scheduleBuffer(this.ctx, wav, dest, this.startCtxTime, ticksToSeconds(this.startTick, project.tempo), project);
  }

  private async scheduleBuffer(
    ctx: BaseAudioContext,
    wavBase64: string,
    dest: AudioNode,
    when: number,
    offset: number,
    project?: Project,
  ): Promise<void> {
    const buffer = await bufferFromWav(ctx, wavBase64);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(dest);
    if (project?.cycle.enabled && project.cycle.end > project.cycle.start) {
      source.loop = true;
      source.loopStart = ticksToSeconds(project.cycle.start, project.tempo);
      source.loopEnd = Math.min(buffer.duration, ticksToSeconds(project.cycle.end, project.tempo));
    }
    const startAt = ctx === this.ctx ? Math.max(when, ctx.currentTime) : when;
    const late = ctx === this.ctx ? startAt - when : 0;
    source.start(startAt, Math.min(buffer.duration, Math.max(0, offset + late)));
    if (ctx === this.ctx) this.vstSources.push(source);
  }

  private async scheduleAudio(
    ctx: BaseAudioContext,
    region: Region,
    origin: number,
    tempo: number,
    dest: AudioNode,
    timeBase: number,
  ): Promise<void> {
    if (!region.audio) return;
    let buffer = this.audioBuffers.get(region.id);
    if (!buffer) {
      buffer = await bufferFromWav(ctx, region.audio.wavBase64);
      this.audioBuffers.set(region.id, buffer);
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    const offset = region.audio.offset;
    const duration = Math.min(buffer.duration - offset, ticksToSeconds(region.length, tempo));
    if (duration <= 0) return;
    const when = timeBase === 0 ? ticksToSeconds(origin, tempo) : timeBase + ticksToSeconds(origin, tempo);
    gain.gain.value = region.audio.gain;
    if (region.audio.fadeIn > 0) {
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(region.audio.gain, when + region.audio.fadeIn);
    }
    if (region.audio.fadeOut > 0) {
      gain.gain.setValueAtTime(region.audio.gain, when + Math.max(0, duration - region.audio.fadeOut));
      gain.gain.linearRampToValueAtTime(0.0001, when + duration);
    }
    source.connect(gain);
    gain.connect(dest);
    const startAt = Math.max(when, ctx.currentTime);
    const late = startAt - when;
    source.start(startAt, offset + Math.max(0, late), Math.max(0.01, duration - Math.max(0, late)));
  }

  private trigger(ctx: BaseAudioContext, track: Track, pitch: number, velocity: number, when: number, duration: number, dest: AudioNode): void {
    let handle: VoiceHandle;
    if (track.instrument === "drums") handle = playDrum(ctx, dest, pitch, velocity, when, track.presetId === "kit-tight");
    else if (isDrumKind(track.instrument)) {
      const tone = track.tone ?? { mode: 0, color: 0.5, motion: 0.3 };
      handle = playRendered(ctx, dest, renderDrum(track.instrument, pitch, velocity, ctx.sampleRate, tone), when);
    }
    else if (track.instrument === "sampler" && (track.sampleMode ?? "keys") === "keys") {
      const buffer = this.samplerBuffers.get(track.id);
      if (!buffer) handle = playSynth(ctx, dest, pitch, velocity, when, duration, track.synth);
      else handle = playSampler(ctx, dest, buffer, pitch, track.samplerRoot, velocity, when, duration);
    } else if (track.instrument === "synth") handle = playSynth(ctx, dest, pitch, velocity, when, duration, track.synth);
    else if (track.instrument === "external") {
      if (ctx === this.ctx) this.sendExternal(pitch, velocity, when, duration);
      handle = { stop() { /* note off is already scheduled */ } };
    } else {
      const buffer = needsSample(track.instrument) || track.sampleMode === "slice" ? this.samplerBuffers.get(track.id) : undefined;
      const sample = buffer ? buffer.getChannelData(0) : undefined;
      const tone = track.tone ?? { mode: track.sampleMode === "slice" ? 1 : 0, color: 0.5, motion: 0.3 };
      const samples = renderTone(track.instrument, pitch, velocity, duration, ctx.sampleRate, tone, sample);
      handle = playRendered(ctx, dest, samples, when);
    }
    if (ctx === this.ctx) {
      const limit = normalizeEngineSettings(this.project?.engine).polyphony;
      this.voices = pruneVoices(this.voices, ctx.currentTime);
      const stolen = voicesToSteal(this.voices, limit, when);
      const stopAt = Math.max(ctx.currentTime, when);
      for (const voice of stolen) voice.handle.stop(stopAt);
      if (stolen.length > 0) {
        const dropped = new Set(stolen);
        this.voices = this.voices.filter((voice) => !dropped.has(voice));
      }
      this.voices.push({ handle, start: when, end: when + duration + 1 });
    }
  }

  private stopVoices(): void {
    const now = this.ctx?.currentTime ?? 0;
    this.voices.forEach((voice) => voice.handle.stop(now));
    this.voices = [];
    this.vstSources.forEach((source) => {
      try { source.stop(now); } catch { /* already stopped */ }
    });
    this.vstSources = [];
  }

  private disposeChannel(channel: ChannelGraph): void {
    channel.inserts.forEach((fx) => fx.dispose());
    channel.input.disconnect();
    channel.volume.disconnect();
    channel.panner.disconnect();
    channel.analyser.disconnect();
    channel.sendGains.forEach((gain) => gain.disconnect());
  }
}

export const engine = new AudioEngine();
