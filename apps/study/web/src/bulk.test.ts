import { describe, expect, it } from 'vitest';
import { runEach } from './bulk.ts';

describe('runEach', () => {
  it('runs every item at most `limit` at a time and reports failures in input order', async () => {
    let running = 0;
    let peak = 0;
    const progress: number[] = [];
    const failures = await runEach(
      [1, 2, 3, 4, 5, 6, 7],
      async (n) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, (8 - n) * 2));
        running--;
        if (n % 3 === 0) throw new Error(`no ${n}`);
      },
      { limit: 3, onProgress: (d) => progress.push(d) },
    );
    expect(peak).toBe(3);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(failures.map((f) => [f.item, (f.error as Error).message])).toEqual([
      [3, 'no 3'],
      [6, 'no 6'],
    ]);
  });

  it('does nothing for no items', async () => {
    expect(await runEach([], async () => {})).toEqual([]);
  });
});
