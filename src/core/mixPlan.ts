import { trackAudible } from "../shared/project";
import type { EffectSlot, Project, Track } from "../shared/types";

export function activeInserts(inserts: EffectSlot[]): EffectSlot[] {
  return inserts.slice(0, 8).filter((slot) => slot.enabled);
}

export function channelLevel(project: Project, track: Track): number {
  return trackAudible(project, track) ? track.volume : 0;
}

function insertKey(inserts: EffectSlot[]): string {
  return inserts.slice(0, 8).map((slot) => `${slot.id}:${slot.type}:${slot.enabled ? 1 : 0}`).join(",");
}

export function graphKey(project: Project, renderedTracks: Iterable<string> = []): string {
  const rendered = new Set(renderedTracks);
  const tracks = project.tracks.map((track) => {
    const sends = track.sends.map((send) => send.auxId).sort().join(",");
    return [track.id, track.type, rendered.has(track.id) ? "vst" : "live", insertKey(track.inserts), sends].join(":");
  });
  const auxes = project.auxes.map((aux) => `${aux.id}:${insertKey(aux.inserts)}`);
  return [
    `sr:${project.engine?.sampleRate ?? 44100}`,
    `master:${insertKey(project.master.inserts)}`,
    `aux:${auxes.join("|")}`,
    `trk:${tracks.join("|")}`,
  ].join(";");
}

export function mixNeedsRebuild(previousKey: string | null, project: Project, renderedTracks: Iterable<string> = []): boolean {
  return previousKey !== graphKey(project, renderedTracks);
}
