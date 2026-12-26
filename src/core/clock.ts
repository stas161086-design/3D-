import { secondsToTicks } from "../shared/time";
import type { CycleRange } from "../shared/types";

export function linearTick(startTick: number, elapsedSeconds: number, tempo: number): number {
  return startTick + secondsToTicks(Math.max(0, elapsedSeconds), tempo);
}

export function displayTick(tick: number, cycle: CycleRange): number {
  if (!cycle.enabled || cycle.end <= cycle.start) return tick;
  if (tick < cycle.end) return tick;
  const length = cycle.end - cycle.start;
  const over = tick - cycle.start;
  return cycle.start + ((over % length) + length) % length;
}

export function cycleWindows(cycle: CycleRange, from: number, to: number): { start: number; end: number; shift: number }[] {
  if (!cycle.enabled || cycle.end <= cycle.start) return [{ start: from, end: to, shift: 0 }];
  const windows: { start: number; end: number; shift: number }[] = [];
  const length = cycle.end - cycle.start;
  let cursor = from;
  let guard = 0;
  while (cursor < to && guard++ < 16) {
    const local = cycle.start + ((((cursor - cycle.start) % length) + length) % length);
    const room = cycle.end - local;
    const span = Math.min(room, to - cursor);
    if (span <= 0) break;
    windows.push({ start: local, end: local + span, shift: cursor - local });
    cursor += span;
  }
  return windows;
}
