import type { EngineSettings } from "../shared/types";

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  sampleRate: 44100,
  polyphony: 32,
  lookaheadMs: 180,
};

export function normalizeEngineSettings(value: Partial<EngineSettings> | undefined): EngineSettings {
  const sampleRate = value?.sampleRate === 48000 ? 48000 : 44100;
  const polyphony = clampInt(value?.polyphony, 8, 64, DEFAULT_ENGINE_SETTINGS.polyphony);
  const lookaheadMs = clampInt(value?.lookaheadMs, 60, 400, DEFAULT_ENGINE_SETTINGS.lookaheadMs);
  return { sampleRate, polyphony, lookaheadMs };
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value as number)));
}
