// Run under `node --watch` by extractLimits.test.ts: one isolated extraction, result on stdout.

import { extractIsolated } from '../src/extractRun.ts';

const html = '<html><body><h1>Title</h1><p>Body text under watch.</p></body></html>';
try {
  const r = await extractIsolated(new TextEncoder().encode(html), 'text/html', 'https://x.test');
  console.log(`RESULT ${JSON.stringify({ ok: true, text: r?.text })}`);
} catch (e) {
  console.log(`RESULT ${JSON.stringify({ ok: false, error: String((e as Error).message) })}`);
}
