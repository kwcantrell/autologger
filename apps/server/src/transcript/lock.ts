// One writer at a time per session transcript: every op or job that stores edits, switches runs
// or rebuilds the read model takes this lock first (until its transaction ends).

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.ts';

export async function lockTranscript(db: DbOrTx, sessionId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`transcript:${sessionId}`}))`);
}
