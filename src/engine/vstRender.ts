import { host } from "../host";
import { normalizeEngineSettings } from "../core/settings";
import { expandMidiNotes } from "../shared/midiFx";
import { projectDuration } from "../shared/project";
import { ticksToSeconds } from "../shared/time";
import type { EffectSlot, Project, Region, Track, VstPluginRef } from "../shared/types";
import { decodeWav, encodeWav } from "../shared/wav";
import { createEffect } from "./effects";

const TAIL_SECONDS = 2;

function sampleRateOf(project: Project): number {
  return normalizeEngineSettings(project.engine).sampleRate;
}

export function trackUsesVst(track: Track): boolean {
  return Boolean(track.vst) || track.inserts.some((slot) => slot.enabled && slot.type === "vst" && slot.vst);
}

export function projectUsesVst(project: Project): boolean {
  return project.tracks.some(trackUsesVst);
}

function paramsOf(plugin: VstPluginRef): Record<string, number> {
  return plugin.params ?? {};
}

function collectNotes(project: Project, track: Track, extra: Region[]): string {
  const sampleRate = sampleRateOf(project);
  const lines: string[] = [];
  for (const region of [...track.regions, ...extra]) {
    const loops = Math.max(1, region.loopCount);
    for (let loop = 0; loop < loops; loop++) {
      const origin = region.start + loop * region.length;
      for (const note of expandMidiNotes(region.notes, track.midiFx)) {
        if (note.start >= region.length) continue;
        const start = Math.round(ticksToSeconds(origin + note.start, project.tempo) * sampleRate);
        const length = Math.max(1, Math.round(ticksToSeconds(Math.min(note.length, region.length - note.start), project.tempo) * sampleRate));
        lines.push(`${start} ${length} ${note.pitch} ${(note.velocity / 127).toFixed(3)}`);
      }
    }
  }
  return lines.join("\n");
}

function padWav(bytes: Uint8Array, seconds: number): Uint8Array {
  const pcm = decodeWav(bytes);
  const extra = Math.ceil(seconds * pcm.sampleRate);
  const samples = pcm.samples.map((channel) => {
    const next = new Float32Array(channel.length + extra);
    next.set(channel);
    return next;
  });
  if (samples.length === 1) samples.push(samples[0].slice());
  return encodeWav({ sampleRate: pcm.sampleRate, channels: 2, samples: samples.slice(0, 2) });
}

async function applyBuiltin(bytes: Uint8Array, slot: EffectSlot): Promise<Uint8Array> {
  const pcm = decodeWav(bytes);
  const frames = pcm.samples[0]?.length ?? 1;
  const offline = new OfflineAudioContext(2, Math.max(1, frames), pcm.sampleRate);
  const buffer = offline.createBuffer(2, Math.max(1, frames), pcm.sampleRate);
  buffer.copyToChannel(new Float32Array(pcm.samples[0]), 0);
  buffer.copyToChannel(new Float32Array(pcm.samples[1] ?? pcm.samples[0]), 1);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  const effect = createEffect(offline, slot);
  source.connect(effect.input);
  effect.output.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return encodeWav({
    sampleRate: pcm.sampleRate,
    channels: 2,
    samples: [rendered.getChannelData(0), rendered.getChannelData(1)],
  });
}

async function applyInserts(bytes: Uint8Array, inserts: EffectSlot[]): Promise<Uint8Array> {
  let current = bytes;
  let padded = false;
  for (const slot of inserts.slice(0, 8)) {
    if (!slot.enabled) continue;
    if (slot.type === "vst" && slot.vst) {
      if (!padded) {
        current = padWav(current, TAIL_SECONDS);
        padded = true;
      }
      current = new Uint8Array(await host.vstProcess({
        path: slot.vst.path,
        classId: slot.vst.classId,
        params: paramsOf(slot.vst),
        wav: current,
      }));
    } else if (slot.type !== "vst") {
      current = await applyBuiltin(current, slot);
    }
  }
  return current;
}

export async function renderVstTrack(
  project: Project,
  track: Track,
  dry: (seconds: number, sampleRate: number) => Promise<Uint8Array>,
  extraRegions: Region[] = [],
): Promise<Uint8Array> {
  const sampleRate = sampleRateOf(project);
  const seconds = ticksToSeconds(projectDuration(project), project.tempo) + TAIL_SECONDS;
  let wav: Uint8Array;
  if (track.vst) {
    wav = new Uint8Array(await host.vstRender({
      path: track.vst.path,
      classId: track.vst.classId,
      params: paramsOf(track.vst),
      notes: collectNotes(project, track, extraRegions),
      seconds,
      sampleRate,
    }));
  } else {
    wav = await dry(seconds, sampleRate);
  }
  return applyInserts(wav, track.inserts);
}

export async function renderVstNote(plugin: VstPluginRef, pitch: number, velocity: number, sampleRate = 44100): Promise<Uint8Array> {
  const length = Math.round(0.45 * sampleRate);
  return new Uint8Array(await host.vstRender({
    path: plugin.path,
    classId: plugin.classId,
    params: paramsOf(plugin),
    notes: `0 ${length} ${pitch} ${(velocity / 127).toFixed(3)}`,
    seconds: 1.2,
    sampleRate,
  }));
}
