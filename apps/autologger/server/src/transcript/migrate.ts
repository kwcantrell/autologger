// Check or run the one-time move of pre-v2 transcripts to transcripts v2 by hand (the worker does
// it in the background at startup; packages/transcripts/src/migrateV2.ts):
//
//   node --env-file-if-exists=../../../.env src/transcript/migrate.ts [--dry-run] [--session <id>…]
//
// It prints one line per session and a summary; --dry-run rolls every session back.

import { migrateAll, summarize } from '@autologger/transcripts';
import { sqlClient } from '../db/client.ts';
import '../transcripts.ts';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const sessionIds = args.flatMap((a, i) => (args[i - 1] === '--session' ? [a] : []));
const started = Date.now();
const results = await migrateAll({
  dryRun,
  ...(sessionIds.length ? { sessionIds } : {}),
  log: (r) =>
    console.log(
      `${r.sessionId}\t${r.outcome}\t${r.segments} segments\t${r.words} words\t${r.textEdits} text edits\t${r.speakerEdits} speaker edits\t${r.speakerNames} names${r.reason ? `\t${r.reason}` : ''}`,
    ),
});
const totals = summarize(results);
console.log(JSON.stringify({ dryRun, ...totals, seconds: (Date.now() - started) / 1000 }));
await sqlClient.end();
if (totals.failed) process.exitCode = 1;
