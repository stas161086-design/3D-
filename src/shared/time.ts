export const PPQ = 480;
export const BEATS_PER_BAR_DEFAULT = 4;

export function ticksPerBeat(): number {
  return PPQ;
}

export function ticksPerBar(beatsPerBar = BEATS_PER_BAR_DEFAULT): number {
  return PPQ * beatsPerBar;
}

export function ticksToSeconds(ticks: number, tempo: number): number {
  return (ticks / PPQ) * (60 / tempo);
}

export function secondsToTicks(seconds: number, tempo: number): number {
  return (seconds * tempo * PPQ) / 60;
}

export function formatPosition(ticks: number, beatsPerBar = BEATS_PER_BAR_DEFAULT): string {
  const safe = Math.max(0, ticks);
  const barTicks = ticksPerBar(beatsPerBar);
  const bar = Math.floor(safe / barTicks) + 1;
  const withinBar = safe - (bar - 1) * barTicks;
  const beat = Math.floor(withinBar / PPQ) + 1;
  const tick = Math.floor(withinBar - (beat - 1) * PPQ);
  return `${bar}.${beat}.${tick.toString().padStart(3, "0")}`;
}

export function quantizeTicks(ticks: number, grid: number): number {
  if (grid <= 0) return Math.round(ticks);
  return Math.round(ticks / grid) * grid;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  if (gain <= 0.00001) return -60;
  return 20 * Math.log10(gain);
}
