// Kernel rows that hold AutoLogger scope ids without a foreign key (the kernel never references
// a variant's tables): change-log entries and jobs of sessions and shows. Deleting a session,
// show or team deletes them too, as the foreign-key cascade did before the kernel moved out —
// and the knowledge module's wiki rows of those shows and sessions (see onSpacesDeleted).

import { changes, jobs } from '@autologger/kernel';
import { onSourcesDeleted, onSpacesDeleted } from '@autologger/knowledge';
import { inArray, or } from 'drizzle-orm';
import type { DbOrTx } from './client.ts';

export async function deleteScopeRows(
  db: DbOrTx,
  scope: { sessionIds?: string[]; showIds?: string[] },
): Promise<void> {
  const sessionIds = scope.sessionIds ?? [];
  const showIds = scope.showIds ?? [];
  if (!sessionIds.length && !showIds.length) return;
  const of = (t: typeof changes | typeof jobs) =>
    or(
      sessionIds.length ? inArray(t.sessionId, sessionIds) : undefined,
      showIds.length ? inArray(t.showId, showIds) : undefined,
    );
  await db.delete(changes).where(of(changes));
  await db.delete(jobs).where(of(jobs));
  // Wiki pages of deleted shows go; recaps of deleted sessions stay, unlinked (the knowledge
  // module's cascades, which no longer come from foreign keys).
  await onSpacesDeleted(db, showIds);
  await onSourcesDeleted(db, sessionIds);
}
