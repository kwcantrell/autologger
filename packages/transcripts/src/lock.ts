// One writer at a time per session transcript: every op or job that stores edits, switches runs
// or rebuilds the read model takes this lock first (until its transaction ends).

import type { DbOrTx } from '@autologger/kernel';
import { sql } from 'drizzle-orm';

export async function lockTranscript(db: DbOrTx, sessionId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`transcript:${sessionId}`}))`);
}
