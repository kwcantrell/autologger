// Change-log entries and jobs hold session and show ids without a foreign key (kernel tables never
// reference AutoLogger's); deleting a session, show or team must delete them as the cascade did.

import { changes, jobs, newId } from '@autologger/kernel';
import { inArray, or } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/client.ts';
import { call, resetDb, setupDb, studio } from './harness.ts';

beforeAll(setupDb);
beforeEach(resetDb);

/** A recorded change (an event) and a queued job in the session, so both tables have rows. */
async function fill(owner: Awaited<ReturnType<typeof studio>>['owner'], sessionId: string) {
  await call(owner, 'events.create', { sessionId, category: 'Note', message: 'mark' });
  await db.insert(jobs).values({ id: newId('job'), kind: 'embed', sessionId });
}

async function rowsOf(ids: { sessionIds: string[]; showIds: string[] }) {
  const where = (t: typeof changes | typeof jobs) =>
    or(inArray(t.sessionId, ids.sessionIds), inArray(t.showId, ids.showIds));
  return {
    changes: (await db.select({ id: changes.id }).from(changes).where(where(changes))).length,
    jobs: (await db.select({ id: jobs.id }).from(jobs).where(where(jobs))).length,
  };
}

describe('deleting a scope deletes its change log and jobs', () => {
  it('sessions.delete, shows.delete and teams.delete leave no rows behind', async () => {
    const { owner, team, show, session } = await studio();
    // A second session, a show-level job in a second show, to delete with the show and the team.
    const other = await call(owner, 'sessions.create', { showId: show.id });
    const show2 = await call(owner, 'shows.create', { teamId: team.id, name: 'Second' });
    const session2 = await call(owner, 'sessions.create', { showId: show2.id });
    for (const s of [session, other, session2]) await fill(owner, s.id);
    await db.insert(jobs).values({ id: newId('job'), kind: 'compile', showId: show2.id });

    const one = { sessionIds: [session.id], showIds: [] };
    expect(await rowsOf(one)).toEqual({ changes: expect.any(Number), jobs: 1 });
    expect((await rowsOf(one)).changes).toBeGreaterThan(0);
    await call(owner, 'sessions.delete', { sessionId: session.id });
    expect(await rowsOf(one)).toEqual({ changes: 0, jobs: 0 });

    const showRows = { sessionIds: [other.id], showIds: [show.id] };
    expect((await rowsOf(showRows)).changes).toBeGreaterThan(0);
    await call(owner, 'shows.delete', { showId: show.id });
    expect(await rowsOf(showRows)).toEqual({ changes: 0, jobs: 0 });

    const teamRows = { sessionIds: [session2.id], showIds: [show2.id] };
    expect(await rowsOf(teamRows)).toMatchObject({ jobs: 2 });
    await call(owner, 'teams.delete', { teamId: team.id });
    expect(await rowsOf(teamRows)).toEqual({ changes: 0, jobs: 0 });
  });
});
