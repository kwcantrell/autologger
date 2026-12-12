// The AutoLogger fixture seeds the data fixture-answers.json documents, deterministically.
// No object storage in tests: the audio facts (answers.requiresStorage) are not checked here.

import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  assertFixtureTarget,
  expectedAnswers,
  seedFixture,
  silentWav,
} from '../../scripts/fixture.ts';
import { db, schema } from '../db/client.ts';
import { asAgent, call, resetDb, setupDb } from './harness.ts';

// biome-ignore lint/suspicious/noExplicitAny: JSON facts
const answers = JSON.parse(
  readFileSync(new URL('../../scripts/fixture-answers.json', import.meta.url), 'utf8'),
) as Record<string, any>;

async function world() {
  const [owner] = await db.select().from(schema.users);
  const actor = {
    user: {
      id: owner!.id,
      email: owner!.email,
      name: owner!.name,
      isSuperadmin: false,
      status: 'active' as const,
    },
    via: 'web' as const,
    clientName: null,
    tokenId: null,
    device: null,
  };
  const [show] = await call(actor, 'shows.list', {});
  const sessions = await call(actor, 'sessions.list', { showId: show!.id });
  return { actor, show: show!, sessions };
}

/** Every fact of the answers file that does not need storage, recomputed from the database. */
async function facts(): Promise<Record<string, unknown>> {
  const { actor, show, sessions } = await world();
  const [owner] = await db.select().from(schema.users);
  const [team] = await call(actor, 'teams.list', {});
  const byTitle = (t: string) => sessions.find((s) => s.title === t)!;
  const out: Record<string, unknown> = {
    embeddings: 'off',
    ownerEmail: owner!.email,
    teamName: team!.name,
    showName: show.name,
    categoriesInShow: (await call(actor, 'categories.list', { showId: show.id })).length,
    categoryNames: (await call(actor, 'categories.list', { showId: show.id })).map((c) => c.name),
    transcriptRulesInShow: (await call(actor, 'shows.get', { showId: show.id })).transcriptRules
      .length,
    sessionsInShow: sessions.length,
    sessionTitles: sessions.map((s) => s.title).sort(),
  };
  const lines: Record<string, number> = {};
  const dur: Record<string, number> = {};
  for (const k of ['A', 'B', 'C']) {
    const s = byTitle(`Fixture Session ${k}`);
    out[`eventsInSession${k}`] = (await call(actor, 'events.list', { sessionId: s.id })).length;
    out[`topicsInSession${k}`] = (await call(actor, 'topics.list', { sessionId: s.id })).length;
    out[`dashboardsInSession${k}`] = (
      await call(actor, 'dashboards.list', { sessionId: s.id })
    ).length;
    const turns = await call(actor, 'transcript.get', { sessionId: s.id });
    lines[k] = turns.length;
    dur[k] = turns.at(-1)!.endSec;
  }
  out.transcriptLinesBySession = lines;
  out.transcriptDurationSecBySession = dur;
  const text = async (k: string, at: number) => {
    const turns = await call(actor, 'transcript.get', {
      sessionId: byTitle(`Fixture Session ${k}`).id,
    });
    return turns
      .find((t) => t.startSec === at)!
      .words.map((w) => w.w)
      .join(' ');
  };
  out.lineAtSessionA_120s = await text('A', 120);
  out.lineAtSessionB_120s = await text('B', 120);
  out.lineAtSessionC_1800s = await text('C', 1800);
  const pages = (await call(actor, 'wiki.list', { showId: show.id })).pages;
  out.wikiPagesInShow = pages.length;
  out.wikiPageTitles = pages.map((p) => p.title).sort();
  const a = byTitle('Fixture Session A');
  out.wikiPagesCitingSessionA = (
    await call(actor, 'wiki.list', { showId: show.id, citesSession: a.id })
  ).pages.length;
  return out;
}

const sortedTitles = (a: Record<string, unknown>) => ({
  ...a,
  sessionTitles: [...(a.sessionTitles as string[])].sort(),
  wikiPageTitles: [...(a.wikiPageTitles as string[])].sort(),
});

beforeAll(setupDb);

describe('fixture', () => {
  it('seeds the documented answers', async () => {
    await resetDb();
    await seedFixture();
    expect(answers).toEqual(expectedAnswers());
    expect(answers.embeddings).toBe('off');
    const got = await facts();
    const want = sortedTitles(answers);
    for (const [k, v] of Object.entries(got)) expect(v, k).toEqual((want as any)[k]);
    // Every fact outside requiresStorage was checked.
    for (const k of Object.keys(answers))
      if (!answers.requiresStorage.includes(k) && k !== 'requiresStorage')
        expect(got, k).toHaveProperty(k);

    // The wiki is clean (its session citations resolve) and the long session is ~60 minutes.
    const { actor, show } = await world();
    const lint = await call(asAgent(actor), 'wiki.lint', { showId: show.id });
    expect(lint.counts).toMatchObject({
      badCitations: 0,
      unresolvedLinks: 0,
      orphans: 0,
      layout: 0,
    });
    expect(lint.goneSessions).toEqual([]);
  });

  it('is deterministic: two seeds into fresh databases give equal values', async () => {
    await resetDb();
    await seedFixture();
    const first = await facts();
    await resetDb();
    await seedFixture();
    expect(await facts()).toEqual(first);
  });

  it('writes valid silent WAVs of at most 30 s', () => {
    const wav = silentWav(2);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(8000);
    expect(wav.length).toBe(44 + 16000);
    expect(wav.subarray(44).every((b) => b === 128)).toBe(true);
  });
});

describe('assertFixtureTarget', () => {
  const ok = { DATABASE_URL: 'postgres://u:p@localhost:5432/wt_agent_1' };
  it('allows wt_ and nrvo_fixture_ databases and wt-/nrvo-fixture- buckets', () => {
    expect(() => assertFixtureTarget(ok)).not.toThrow();
    expect(() =>
      assertFixtureTarget({
        DATABASE_URL: 'postgres://u@h/nrvo_fixture_x',
        S3_BUCKET: 'wt-agent-1',
      }),
    ).not.toThrow();
    expect(() => assertFixtureTarget({ ...ok, S3_BUCKET: 'nrvo-fixture-x' })).not.toThrow();
  });
  it('refuses unset, user databases and other buckets', () => {
    expect(() => assertFixtureTarget({})).toThrow(/not set/);
    for (const n of ['autologger', 'study', 'autologger_test'])
      expect(() => assertFixtureTarget({ DATABASE_URL: `postgres://u@h/${n}` })).toThrow(n);
    expect(() => assertFixtureTarget({ ...ok, S3_BUCKET: 'autologger' })).toThrow(/bucket/);
  });
});
