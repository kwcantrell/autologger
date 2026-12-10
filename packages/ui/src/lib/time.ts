// Session time as the views print it: hh:mm:ss, hours always shown (00:01:05). The same format as
// AutoLogger's contract (secondsToClock), kept here so the package needs no variant contract.

const p2 = (n: number) => String(n).padStart(2, '0');

export function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}`;
}
