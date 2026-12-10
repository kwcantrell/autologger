// Running extraction where hostile input can't hurt the caller: a worker thread with a hard
// timeout and a memory cap (resourceLimits). The worker's event loop, not the job worker's, is
// the one a pathological document ties up; on timeout the thread is terminated.

import { Worker } from 'node:worker_threads';
import {
  DEFAULT_EXTRACT_LIMITS,
  type Extracted,
  type ExtractLimits,
  ExtractRefused,
} from './extract.ts';

export interface IsolatedOptions {
  limits?: ExtractLimits;
  /** Worker entry (tests only); defaults to extractWorker.ts. */
  workerUrl?: URL;
  /** Wall-clock budget for one extraction (the thread is terminated after it). */
  timeoutMs?: number;
  /** V8 old-generation heap cap of the thread. */
  maxMemoryMb?: number;
}

export const DEFAULT_EXTRACT_TIMEOUT_MS = 30_000;
export const DEFAULT_EXTRACT_MEMORY_MB = 512;

const WORKER_URL = new URL('./extractWorker.ts', import.meta.url);

/** The worker's protocol: one tagged reply. Anything else on the channel is not ours. */
export const EXTRACT_RESULT = 'extract-result';
type Reply =
  | { type: typeof EXTRACT_RESULT; ok: true; result: Extracted | null }
  | { type: typeof EXTRACT_RESULT; ok: false; code: string; message: string };

function isReply(m: unknown): m is Reply {
  return (
    typeof m === 'object' &&
    m !== null &&
    (m as { type?: unknown }).type === EXTRACT_RESULT &&
    typeof (m as { ok?: unknown }).ok === 'boolean'
  );
}

/** extractDocument in a worker thread; failures throw ExtractRefused with a code. */
export function extractIsolated(
  bytes: Uint8Array,
  contentType: string,
  url: string,
  opts: IsolatedOptions = {},
): Promise<Extracted | null> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_EXTRACT_TIMEOUT_MS;
  const memory = opts.maxMemoryMb ?? DEFAULT_EXTRACT_MEMORY_MB;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const worker = new Worker(opts.workerUrl ?? WORKER_URL, {
      workerData: { bytes, contentType, url, limits: opts.limits ?? DEFAULT_EXTRACT_LIMITS },
      resourceLimits: {
        maxOldGenerationSizeMb: memory,
        maxYoungGenerationSizeMb: Math.min(64, Math.max(16, Math.floor(memory / 8))),
        stackSizeMb: 4,
      },
    });
    const timer = setTimeout(
      () =>
        done(() =>
          reject(new ExtractRefused('timeout', `Extraction took longer than ${timeoutMs} ms`)),
        ),
      timeoutMs,
    );
    // Only the worker's own tagged reply settles the call: Node may post other messages on the
    // same channel (under `node --watch` every thread reports its loaded files to the parent).
    worker.on('message', (m: unknown) => {
      if (!isReply(m)) return;
      done(() => (m.ok ? resolve(m.result) : reject(new ExtractRefused(m.code, m.message))));
    });
    worker.on('error', (e: Error & { code?: string }) =>
      done(() =>
        reject(
          e.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new ExtractRefused('out_of_memory', `Extraction ran out of memory (cap ${memory} MB)`)
            : e instanceof RangeError
              ? new ExtractRefused('too_deep', e.message)
              : new ExtractRefused('error', e.message),
        ),
      ),
    );
    worker.on('exit', (code) =>
      done(() => reject(new ExtractRefused('crashed', `Extraction worker exited (${code})`))),
    );
  });
}
