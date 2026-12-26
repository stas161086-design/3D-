export interface PoolVoice<T> {
  handle: T;
  start: number;
  end: number;
}

export function pruneVoices<T extends { stop(when: number): void }>(voices: PoolVoice<T>[], now: number): PoolVoice<T>[] {
  return voices.filter((voice) => voice.end > now);
}

export function voicesSoundingAt<T extends { stop(when: number): void }>(voices: PoolVoice<T>[], at: number): PoolVoice<T>[] {
  return voices.filter((voice) => voice.start <= at && voice.end > at);
}

export function voicesToSteal<T extends { stop(when: number): void }>(voices: PoolVoice<T>[], limit: number, at: number): PoolVoice<T>[] {
  const cap = Math.max(1, limit);
  const sounding = voicesSoundingAt(voices, at);
  if (sounding.length < cap) return [];
  const ordered = [...sounding].sort((a, b) => a.end - b.end || a.start - b.start);
  return ordered.slice(0, sounding.length - cap + 1);
}
