// Bulk decisions on documents: the same per-document op called for each selected document, a few
// at a time, collecting what failed (no bulk op: each decision stays its own change in the log,
// undone on its own).

/** Calls in flight at once. */
export const BULK_CONCURRENCY = 4;

export interface BulkFailure<T> {
  item: T;
  error: unknown;
}

/**
 * Run `fn` on every item, at most `limit` at a time, in order of `items`; `onProgress(done)` after
 * each one settles. Never rejects: returns the items whose call failed, in input order.
 */
export async function runEach<T>(
  items: readonly T[],
  fn: (item: T) => Promise<unknown>,
  {
    limit = BULK_CONCURRENCY,
    onProgress,
  }: { limit?: number; onProgress?: (done: number) => void } = {},
): Promise<BulkFailure<T>[]> {
  const failed = new Map<number, unknown>();
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        await fn(items[i]!);
      } catch (error) {
        failed.set(i, error);
      }
      done++;
      onProgress?.(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return [...failed.entries()]
    .sort(([a], [b]) => a - b)
    .map(([i, error]) => ({ item: items[i]!, error }));
}
