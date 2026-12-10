// Test worker entry: posts messages that are not the extraction protocol (like the dependency
// reports a worker sends under `node --watch`), then runs the real extraction worker.

import { parentPort } from 'node:worker_threads';

parentPort?.postMessage({ 'watch:import': ['file:///stray.ts'] });
parentPort?.postMessage(undefined);
parentPort?.postMessage({ ok: false, code: 'stray', message: 'not ours' });
await import('../src/extractWorker.ts');
