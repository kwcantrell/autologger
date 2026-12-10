// Worker-thread entry for extraction (see extractIsolated in extractRun.ts): runs one
// extractDocument call on the bytes it was given and posts the result or a coded failure, tagged
// `type: 'extract-result'` (the parent ignores any other message on the channel).

import { parentPort, workerData } from 'node:worker_threads';
import { type ExtractLimits, ExtractRefused, extractDocument } from './extract.ts';

const job = workerData as {
  bytes: Uint8Array;
  contentType: string;
  url: string;
  limits: ExtractLimits;
};

try {
  const result = await extractDocument(job.bytes, job.contentType, job.url, job.limits);
  parentPort!.postMessage({ type: 'extract-result', ok: true, result });
} catch (e) {
  const code =
    e instanceof ExtractRefused ? e.code : e instanceof RangeError ? 'too_deep' : 'error';
  parentPort!.postMessage({
    type: 'extract-result',
    ok: false,
    code,
    message: (e as Error).message ?? String(e),
  });
}
