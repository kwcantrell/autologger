// Tool fixes from the rerun of the team knowledge-graph test (#417–#424).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../core/ids.ts';
import { db, schema } from '../db/client.ts';
import { gluedKeyTerms } from '../media/deepgram.ts';
import { asAgent, call, failsWith, makeUser, resetDb, setupDb, studio } from './harness.ts';

beforeAll(setupDb);
beforeEach(resetDb);

async function seed(sessionId: string, segs: [number, number, string, string][]) {
  await db.insert(schema.transcriptSegments).values(
    segs.map(([startSec, endSec, speaker, text]) => ({
      id: newId('seg'),
      sessionId,
      startSec,
      endSec,
      speaker,
      text,
      words: [],
    })),
  );
}

describe('show pages cite other shows of the team (#417)', () => {
  it('accepts the citation, and the show graph has the moment but not the other show’s topics', async () => {
    const { owner, team, show, session } = await studio();
    const other = await call(owner, 'shows.create', { teamId: team.id, name: 'Trippin' });
    const away = await call(owner, 'sessions.create', { showId: other.id, title: 'Trip 28' });
    await call(owner, 'topics.create', { sessionId: away.id, startSec: 0, title: 'Bert in Cuba' });
    const strangerTeam = await call(owner, 'teams.create', { name: 'Elsewhere' });
    const outside = await call(owner, 'sessions.create', {
      showId: (await call(owner, 'shows.create', { teamId: strangerTeam.id, name: 'X' })).id,
    });
    const page = await call(asAgent(owner), 'wiki.upsert', {
      showId: show.id,
      kind: 'person',
      title: 'Bert',
      bodyMd: `- Bert on Trippin [a](@${away.id}:10-20)\n- Here [b](@${session.id}:5-9)\n- Out [c](@${outside.id}:1-2)`,
    });
    expect(page.badCitations.map((c) => [c.sessionId, c.problem])).toEqual([
      [outside.id, 'unknown_session'],
    ]);
    const lint = await call(owner, 'wiki.lint', { showId: show.id });
    expect(lint.counts.badCitations).toBe(1);

    // A member who can read only this show: the other show's session is unknown to them, and
    // their graph leaves it out.
    const member = await makeUser('member@example.com');
    await call(owner, 'teams.invite', { teamId: team.id, email: 'member@example.com' });
    await call(owner, 'teams.setGrant', {
      teamId: team.id,
      userId: member.user.id,
      showId: show.id,
      access: 'write',
    });
    const theirs = await call(asAgent(member), 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Hidden',
      bodyMd: `- [x](@${away.id}:1-2)`,
    });
    expect(theirs.badCitations.map((c) => c.problem)).toEqual(['unknown_session']);
    const seen = await call(member, 'moments.search', { showId: show.id, entities: ['Bert'] });
    expect(seen.moments.map((m) => m.sessionId)).toEqual([session.id]);
    // Counting over the team covers only the shows the member can read.
    const c = await call(member, 'transcript.find', {
      teamId: team.id,
      pattern: 'x',
      countOnly: true,
    });
    expect('sessions' in c && c.sessions).toEqual([]);
    expect((await call(owner, 'wiki.list', { showId: show.id, citesSession: away.id })).total).toBe(
      2,
    );

    const moments = await call(owner, 'moments.search', { showId: show.id, entities: ['Bert'] });
    expect(moments.moments.map((m) => m.sessionId).sort()).toEqual([away.id, session.id].sort());
    const entity = await call(owner, 'graph.entity', { showId: show.id, entity: 'Bert' });
    expect(entity.sessions.map((s) => s.sessionTitle)).toContain('Trip 28');
    // The other show's topics stay out of this show's graph.
    const topics = await call(owner, 'moments.search', {
      showId: show.id,
      query: 'Cuba',
      kinds: ['topic'],
    });
    expect(topics.total).toBe(0);
    const rows = async (section: 'nodes' | 'edges') => {
      const r = await call(owner, 'graph.export', { showId: show.id, section });
      return r.format === 'jsonl' ? r.rows : [];
    };
    const nodes = { rows: await rows('nodes') };
    expect(nodes.rows).toContainEqual(expect.objectContaining({ id: away.id, showId: other.id }));
    const edges = { rows: await rows('edges') };
    expect(edges.rows).not.toContainEqual(
      expect.objectContaining({ label: 'PART_OF', from: away.id }),
    );
  });
});

describe('short capitalised aliases tag (#418)', () => {
  it('matches "AI" as that exact word, and lint lists names too short to tag', async () => {
    const { owner, show, session } = await studio();
    await call(owner, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Artificial intelligence',
      aliases: ['AI', 'Al'],
      bodyMd: 'Machines.',
    });
    await call(owner, 'topics.replace', {
      sessionId: session.id,
      topics: [
        { startSec: 0, title: 'AI in Hollywood' },
        { startSec: 60, title: 'The paid plan' },
        { startSec: 120, title: 'Said hi to ai fans' },
      ],
    });
    await seed(session.id, [
      [0, 5, 'Dana', 'AI is coming.'],
      [5, 9, 'Dana', 'I said hi.'],
    ]);
    const tagged = await call(owner, 'moments.search', {
      showId: show.id,
      entities: ['Artificial intelligence'],
      kinds: ['topic', 'transcript'],
    });
    expect(tagged.moments.map((m) => m.title)).toEqual(['AI in Hollywood', 'Dana']);
    const lint = await call(owner, 'wiki.lint', { showId: show.id });
    expect(lint.untaggableNames).toEqual([
      expect.objectContaining({ title: 'Artificial intelligence', names: ['Al'] }),
    ]);
    expect(lint.counts.untaggableNames).toBe(1);
  });
});

describe('transcript.text ranges, ends and afterToSec (#419)', () => {
  it('reads several ranges in one call and shows segment ends', async () => {
    const { owner, session } = await studio();
    await seed(session.id, [
      [0, 10, 'A', 'Intro.'],
      [10, 40, 'A', 'A long story.'],
      [100, 105, 'B', 'Later.'],
      [200, 210, 'B', 'End.'],
    ]);
    const r = await call(owner, 'transcript.text', {
      sessionId: session.id,
      ranges: [
        { fromSec: 20, toSec: 30 },
        { fromSec: 99, toSec: 101 },
      ],
      format: 'compact',
      ends: true,
    });
    expect(r.text).toBe(
      '## 20–30\n@10.0–40.0 A: A long story.\n\n## 99–101\n@100.0–105.0 B: Later.',
    );
    expect(r).toMatchObject({ rangesRead: 2, segments: 2, nextFromSec: null });
    const stamped = await call(owner, 'transcript.text', {
      sessionId: session.id,
      toSec: 50,
      format: 'compact',
      stampEverySec: 60,
      ends: true,
    });
    expect(stamped.text).toBe('@0.0–10.0 A: Intro. A long story. [–@40.0]');
    expect(stamped.afterToSec).toEqual({ fromSec: 100, segments: 2 });
    await failsWith(
      call(owner, 'transcript.text', {
        sessionId: session.id,
        ranges: [{ fromSec: 0, toSec: 1801 }],
      }),
      'bad_request',
    );
    // A first range longer than maxChars: its first segments, and where to read on.
    const cut = await call(owner, 'transcript.text', {
      sessionId: session.id,
      ranges: [{ fromSec: 0, toSec: 300 }],
      maxChars: 1000,
    });
    expect(cut).toMatchObject({ rangesRead: 1, nextFromSec: null });
    await failsWith(
      call(owner, 'transcript.text', {
        sessionId: session.id,
        fromSec: 0,
        ranges: [{ fromSec: 0, toSec: 1 }],
      }),
      'bad_request',
    );
  });
});

describe('safer segment edits and rename preview (#420)', () => {
  it('find/replace edits part of a segment; agents may not drop most of one by accident', async () => {
    const { owner, session } = await studio();
    await seed(session.id, [
      [0, 10, 'A', 'One two three four five six seven eight nine ten.'],
      [10, 20, 'Speaker 1', 'Hello there.'],
      [20, 30, 'Speaker 1', 'Bye.'],
    ]);
    const agent = asAgent(owner);
    await failsWith(
      call(agent, 'transcript.updateSegments', {
        sessionId: session.id,
        updates: [{ segmentId: '@0.0', text: 'One two three.' }],
      }),
      'bad_request',
    );
    await call(agent, 'transcript.updateSegments', {
      sessionId: session.id,
      updates: [{ segmentId: '@0.0', find: 'four five', replace: '4 5' }],
    });
    await failsWith(
      call(agent, 'transcript.updateSegment', {
        sessionId: session.id,
        segmentId: '@0.0',
        find: 'nope',
        replace: 'x',
      }),
      'bad_request',
    );
    await call(agent, 'transcript.updateSegment', {
      sessionId: session.id,
      segmentId: '@10.0',
      text: 'Hi.',
    });
    // The web app's editor may shorten a segment freely.
    await call(owner, 'transcript.updateSegment', {
      sessionId: session.id,
      segmentId: '@0.0',
      text: 'One two three 4 5 six seven eight nine ten.',
    });
    const text = await call(owner, 'transcript.text', { sessionId: session.id, toSec: 10 });
    expect(text.text).toContain('One two three 4 5 six seven eight nine ten.');

    const preview = await call(agent, 'transcript.renameSpeaker', {
      sessionId: session.id,
      fromSec: 5,
      toSec: 25,
      to: 'Dana',
      dryRun: true,
    });
    expect(preview).toMatchObject({ dryRun: true, updated: 2 });
    expect(preview.segments?.map((s) => [s.speaker, s.to, s.text])).toEqual([
      ['Speaker 1', 'Dana', 'Hi.'],
      ['Speaker 1', 'Dana', 'Bye.'],
    ]);
    const found = await call(owner, 'transcript.find', {
      sessionId: session.id,
      speakers: ['Dana'],
      countOnly: true,
    });
    expect(found.total).toBe(0);
  });
});

describe('moments.search time window, bare counts and exclude (#421)', () => {
  it('lists what a session has at a time, counts without a query and drops given ids', async () => {
    const { owner, show, session } = await studio();
    await call(owner, 'topics.replace', {
      sessionId: session.id,
      topics: [
        { startSec: 0, durationSec: 60, title: 'Open' },
        { startSec: 60, durationSec: 60, title: 'Middle' },
      ],
    });
    const at = await call(owner, 'moments.search', {
      showId: show.id,
      sessionId: session.id,
      fromSec: 70,
      toSec: 80,
    });
    expect(at.moments.map((m) => m.title)).toEqual(['Middle']);
    const all = await call(owner, 'moments.search', {
      showId: show.id,
      kinds: ['topic'],
      countOnly: true,
    });
    expect(all.total).toBe(2);
    const open = (await call(owner, 'moments.search', { showId: show.id, query: 'Open' }))
      .moments[0]!;
    const without = await call(owner, 'moments.search', {
      showId: show.id,
      kinds: ['topic'],
      countOnly: true,
      exclude: [open.id],
    });
    expect(without.total).toBe(1);
    await failsWith(
      call(owner, 'moments.search', { showId: show.id, fromSec: 1 } as never),
      'bad_request',
    );
  });
});

describe('search stop words and team-wide transcript counts (#422)', () => {
  it('explains a stop-word query and counts matches per session and speaker', async () => {
    const { owner, team, show, session } = await studio();
    const second = await call(owner, 'sessions.create', { showId: show.id, title: 'Two' });
    await seed(session.id, [
      [0, 5, 'Dana', 'just what it is, Kreischer'],
      [5, 9, 'Tom', 'Krisher again'],
    ]);
    await seed(second.id, [[0, 5, 'Dana', 'Kreischer']]);
    const agent = asAgent(owner);
    const empty = await call(agent, 'search', { query: 'just what it is' });
    expect(empty).toMatchObject({ hits: [], note: expect.stringContaining('transcript_find') });

    const counted = await call(agent, 'transcript.find', {
      teamId: team.id,
      patterns: ['Kreischer', 'Krisher'],
      countOnly: true,
    });
    expect(counted).toMatchObject({ total: 3, counts: [2, 1] });
    expect(
      'counts' in counted && counted.sessions?.map((s) => [s.sessionId, s.total, s.counts]),
    ).toEqual([
      [session.id, 2, [1, 1]],
      [second.id, 1, [1, 0]],
    ]);
    const bySpeaker = await call(agent, 'transcript.find', {
      sessionId: session.id,
      pattern: 'r',
      speakers: ['Dana', 'Tom', 'Nobody'],
      countOnly: true,
    });
    expect('bySpeaker' in bySpeaker && bySpeaker.bySpeaker).toEqual({
      Dana: 1,
      Tom: 1,
      Nobody: 0,
    });
    await failsWith(
      call(agent, 'transcript.find', { showId: show.id, pattern: 'x', idsOnly: true }),
      'bad_request',
    );
    expect(
      gluedKeyTerms(
        ['LeeAnnemi and LeeAnn, LeeAnn’s', 'Mennonites'],
        ['LeeAnn', 'Ari', 'Mennonite'],
      ).map((g) => g.words),
    ).toEqual([[{ word: 'LeeAnnemi', count: 1 }]]);
  });
});

describe('citation saves report what they rewrote (#423)', () => {
  it('returns episode refs, hints the stored form, and lists a relabel once', async () => {
    const { owner, show, session } = await studio();
    await call(owner, 'shows.update', { showId: show.id, code: 'LNT' });
    await call(owner, 'sessions.update', { sessionId: session.id, episode: '7' });
    const agent = asAgent(owner);
    const page = await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Refs',
      bodyMd:
        'A [x](@LNT-7:10-20) and [x](@LNT-7:30-40). [00:00:01](@LNT-7:50-60) [00:00:01](@LNT-7:50-60)',
    });
    expect(page.episodeRefs).toEqual([{ ref: 'LNT-7', sessionId: session.id }]);
    expect(page.relabeledCitations).toHaveLength(1);
    await expect(
      call(agent, 'wiki.patch', {
        pageId: page.id,
        edits: [{ find: '[x](@LNT-7:10-20)', replace: 'y' }],
      }),
    ).rejects.toThrow(`write @${session.id}: for @LNT-7:`);
  });
});

describe('events.deleteMany, compact topics.update, one-fact items (#424)', () => {
  it('deletes many events at once, all or nothing', async () => {
    const { owner, show, session } = await studio();
    const agent = asAgent(owner);
    const made = await call(agent, 'events.createMany', {
      sessionId: session.id,
      events: [
        { category: 'Note', message: 'a', atSec: 1 },
        { category: 'Note', message: 'b', atSec: 2 },
      ],
      compact: false,
    });
    const ids = (made as { id: string }[]).map((e) => e.id);
    await failsWith(
      call(agent, 'events.deleteMany', { sessionId: session.id, eventIds: [...ids, 'evt_gone'] }),
      'not_found',
    );
    expect(
      await call(agent, 'events.deleteMany', { sessionId: session.id, eventIds: ids }),
    ).toEqual({ deleted: 2 });
    expect(await call(owner, 'events.list', { sessionId: session.id })).toEqual([]);
    // One group undoes the whole deletion.
    const [del] = await call(owner, 'changes.list', { sessionId: session.id, grouped: true });
    expect(del).toMatchObject({ op: 'events.deleteMany', groupSize: 2 });
    await call(owner, 'changes.revertGroup', { groupId: del!.groupId! });
    expect(await call(owner, 'events.list', { sessionId: session.id })).toHaveLength(2);

    const [topic] = await call(owner, 'topics.replace', {
      sessionId: session.id,
      topics: [{ startSec: 0, title: 'Open' }],
    });
    expect(await call(agent, 'topics.update', { topicId: topic!.id, title: 'Opening' })).toEqual({
      id: topic!.id,
      startSec: 0,
      level: 1,
      title: 'Opening',
    });

    const s = session.id;
    await call(owner, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Facts',
      bodyMd: `- Produced by the [[Network]] [a](@${s}:10-20) [b](@${s}:900-920)`,
    });
    expect((await call(owner, 'wiki.lint', { showId: show.id })).tagWarnings).toEqual([]);
  });
});
