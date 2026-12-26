export interface PoolVoice<T> {
  handle: T;
  end: number;
}

export function pruneVoices<T extends { stop(when: number): void }>(voices: PoolVoice<T>[], now: number): PoolVoice<T>[] {
  return voices.filter((voice) => voice.end > now);
}

export function voicesToSteal<T extends { stop(when: number): void }>(voices: PoolVoice<T>[], limit: number): PoolVoice<T>[] {
  const cap = Math.max(1, limit);
  if (voices.length < cap) return [];
  const ordered = [...voices].sort((a, b) => a.end - b.end);
  return ordered.slice(0, voices.length - cap + 1);
}
