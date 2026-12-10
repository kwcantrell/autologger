// Write schema/transcript-run.v1.json from the Zod schema (npm run schema).
import { writeFileSync } from 'node:fs';
import { transcriptRunJsonSchema } from '../src/contract/transcriptRun.ts';

const out = new URL('../schema/transcript-run.v1.json', import.meta.url);
writeFileSync(out, `${JSON.stringify(transcriptRunJsonSchema(), null, 2)}\n`);
console.log(`wrote ${out.pathname}`);
