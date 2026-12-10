// Session clock text for change-log summaries and transcript lines (HH:MM:SS from seconds).

const p2 = (n: number) => String(n).padStart(2, '0');

/** Seconds as HH:MM:SS (floored, never negative). */
export function secondsToClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${p2(h)}:${p2(m)}:${p2(s % 60)}`;
}
