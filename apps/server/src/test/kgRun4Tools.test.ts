// Tool fixes from the fourth run of the team knowledge-graph test (#433–#436).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../core/ids.ts';
import { db, schema } from '../db/client.ts';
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

describe('wiki saves return review items; aliases without the body (#433)', () => {
  it("lists the saved page's tag warnings and unheard links, and patches aliases alone", async () => {
    const { owner, show, session } = await studio();
    await seed(session.id, [
      [0, 30, 'Dana', 'This one is about the horse'],
      [900, 930, 'Dana', 'And now the boat'],
    ]);
    const agent = asAgent(owner);
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'person',
      title: 'Bert Kreischer',
      bodyMd: 'A comic.',
    });
    const saved = await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'session',
      sessionId: session.id,
      title: 'Ep 1',
      aliases: ['One'],
      bodyMd: [
        '- The horse [00:00:00](@0-30), then the boat with [[Bert Kreischer]] [00:15:00](@900-930)',
        '- Fine line [00:00:00](@0-30)',
      ].join('\n'),
    });
    expect(saved.tagWarnings).toMatchObject({
      count: 1,
      blocks: [{ reason: 'story_spread', links: ['Bert Kreischer'] }],
    });
    expect(saved.tagWarnings!.blocks[0]).not.toHaveProperty('markdown');
    // Bert is neither named nor speaking in either range.
    expect(saved.unheardLinks).toMatchObject({
      count: 2,
      items: [{ links: ['Bert Kreischer'] }, {}],
    });

    // Aliases alone: the body stays, and a clean page reports no review items.
    await failsWith(
      call(agent, 'wiki.upsert', {
        showId: show.id,
        kind: 'session',
        pageId: saved.id,
        title: 'Ep 1',
        aliases: [],
      } as never),
      'bad_request',
    );
    const patched = await call(agent, 'wiki.patch', { pageId: saved.id, aliases: [] });
    expect(patched.revision).toBe(saved.revision + 1);
    // The aliases write is in the change log and undoes like any edit.
    const [change] = await call(agent, 'changes.list', { showId: show.id, entityId: saved.id });
    await call(agent, 'changes.revert', { changeId: change!.id });
    expect((await call(agent, 'wiki.get', { pageId: saved.id })).aliases).toEqual(['One']);
    await call(agent, 'wiki.patch', { pageId: saved.id, aliases: [] });
    const page = await call(agent, 'wiki.get', { pageId: saved.id });
    expect(page.aliases).toEqual([]);
    expect(page.bodyMd).toContain('Fine line');
    const clean = await call(agent, 'wiki.patch', {
      pageId: saved.id,
      edits: [{ find: ' with [[Bert Kreischer]]', replace: '' }],
    });
    expect(clean.proseSeconds).toBeUndefined();
    // Raw seconds in prose come back on the save, and in lint.
    const leak = await call(agent, 'wiki.patch', {
      pageId: saved.id,
      append: '- They come back to it at 5577 [00:15:00](@900-930)',
    });
    expect(leak.proseSeconds).toEqual([expect.stringContaining('at 5577')]);
    expect((await call(agent, 'wiki.lint', { showId: show.id })).counts.proseSeconds).toBe(1);
    expect(clean.tagWarnings).toBeUndefined();
    expect(clean.unheardLinks).toBeUndefined();
    await failsWith(call(agent, 'wiki.patch', { pageId: saved.id }), 'bad_request');
  });
});

describe('citation tags and labels (#434)', () => {
  it('tags a one-citation paragraph only up to its sentence, and relabels timecodes after an episode', async () => {
    const { owner, show, session } = await studio();
    const agent = asAgent(owner);
    for (const title of ['Ari Shaffir', 'Bert Kreischer', 'Tom Segura'])
      await call(agent, 'wiki.upsert', { showId: show.id, kind: 'person', title, bodyMd: 'x' });
    const saved = await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Intros',
      bodyMd: [
        `[[Ari Shaffir]] opens the show [YBT 28 · 0:00:05](@${session.id}:65-90) with [[Tom Segura]]. Later he tours with [[Bert Kreischer]].`,
        '',
        `Tom at 5:30 in the morning [his 5:30 alarm](@${session.id}:200-230).`,
      ].join('\n'),
    });
    expect(saved.relabeledCitations).toMatchObject([
      { label: 'YBT 28 · 0:01:05', sentLabel: 'YBT 28 · 0:00:05' },
    ]);
    const tagged = await call(agent, 'moments.search', {
      showId: show.id,
      pages: ['Intros'],
      compact: false,
    });
    const first = tagged.moments.find((m) => m.startSec === 65)!;
    // The link after the citation in its own sentence still tags; the next sentence's does not.
    expect(first.entities.map((e) => e.title).sort()).toEqual([
      'Ari Shaffir',
      'Intros',
      'Tom Segura',
    ]);
    const bert = await call(agent, 'graph.entity', { showId: show.id, entity: 'Bert Kreischer' });
    expect(bert.momentCount).toBe(0);
  });
});

describe('verify tooling in one call (#435)', () => {
  it('lists hotspot coverage, clips for a whole show and counts for many entities', async () => {
    const { owner, team, show, session } = await studio();
    const agent = asAgent(owner);
    const comment = (n: number, text: string, startSec: number) => ({
      row: {
        id: newId('ytc'),
        sessionId: session.id,
        commentId: `c${n}`,
        ordinal: n,
        text,
        likeCount: 10,
      },
      startSec,
    });
    const comments = [
      comment(1, '1:40 the horse', 100),
      comment(2, '50:00 nobody wrote this up', 3000),
    ];
    await db.insert(schema.youtubeComments).values(comments.map((c) => c.row));
    await db.insert(schema.youtubeCommentAnchors).values(
      comments.map((c) => ({
        id: newId('yta'),
        commentRowId: c.row.id,
        sessionId: session.id,
        startSec: c.startSec,
        endSec: null,
      })),
    );
    await call(agent, 'topics.replace', {
      sessionId: session.id,
      topics: [{ startSec: 0, durationSec: 60, title: 'Dana Lee arrives' }],
    });
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'person',
      title: 'Dana Lee',
      bodyMd: 'Host.',
    });
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'session',
      sessionId: session.id,
      title: 'Ep 1',
      bodyMd: '- [[Dana Lee]] and the horse [a](@110-125)\n- More horse [b](@130-140)',
    });

    const hot = await call(agent, 'comments.list', {
      showId: show.id,
      groupBy: 'hotspot',
      covered: true,
    });
    if (!('hotspots' in hot)) throw new Error('expected hotspots');
    const at = (sec: number) => hot.hotspots.find((h) => h.startSec === sec)!;
    expect(at(100)).toMatchObject({
      citations: 2,
      coveredBy: [{ title: 'Ep 1', startSec: 110 }, {}],
    });
    expect(at(3000)).toMatchObject({ citations: 0, coveredBy: [] });
    await failsWith(
      call(agent, 'comments.list', { showId: show.id, covered: true }),
      'bad_request',
    );
    // Only stop words: a note, not a silent zero.
    expect(
      await call(agent, 'comments.list', { showId: show.id, query: '"what it is"' }),
    ).toMatchObject({ total: 0, note: expect.stringContaining('common words') });

    const clips = await call(agent, 'moments.search', {
      showId: show.id,
      kinds: ['citation'],
      mergeGapSec: 10,
      clipsOnly: true,
    });
    expect(clips.clips).toMatchObject([{ startSec: 110, endSec: 140, moments: 2 }]);

    // Clips never share seconds, even when maxClipSec splits a run of moments.
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Run',
      bodyMd: `- A [a](@${session.id}:1000-1150)\n- B [b](@${session.id}:1140-1300)\n- C [c](@${session.id}:1290-1400)`,
    });
    const run = await call(agent, 'moments.search', {
      showId: show.id,
      pages: ['Run'],
      mergeGapSec: 15,
      clipsOnly: true,
    });
    expect(run.clips!.map((c) => [c.startSec, c.endSec])).toEqual([
      [1000, 1150],
      [1150, 1300],
      [1300, 1400],
    ]);
    await call(agent, 'wiki.delete', {
      pageId: (await call(agent, 'wiki.get', { showId: show.id, title: 'Run' })).id,
    });
    // A possessive in a chapter names its owner.
    await call(agent, 'topics.replace', {
      sessionId: session.id,
      topics: [
        { startSec: 0, durationSec: 60, title: 'Dana Lee arrives' },
        { startSec: 60, durationSec: 60, title: "Dana Lee's horse" },
      ],
    });

    const counts = await call(agent, 'graph.entities', { showId: show.id });
    expect(counts).toMatchObject({ total: 1, nextOffset: null });
    expect(counts.entities).toEqual([
      {
        pageId: expect.any(String),
        title: 'Dana Lee',
        kind: 'person',
        moments: 1,
        topics: 2,
        events: 0,
        sessions: [{ sessionId: session.id, moments: 1, topics: 2, events: 0 }],
      },
    ]);
    expect(
      await call(agent, 'graph.entities', { teamId: team.id, entities: ['Ep 1', 'Nobody'] }),
    ).toMatchObject({ entities: [{ title: 'Ep 1', moments: 2 }], unknownEntities: ['Nobody'] });
    const stranger = asAgent(await makeUser('stranger@example.com'));
    await failsWith(call(stranger, 'graph.entities', { showId: show.id }), 'not_found');
    await failsWith(
      call(stranger, 'comments.list', { showId: show.id, groupBy: 'hotspot', covered: true }),
      'not_found',
    );
  });
});

describe('small gaps (#436)', () => {
  it('says where a refused atText is, and filters changes by text', async () => {
    const { owner, session } = await studio();
    await seed(session.id, [
      [0, 5, 'Dana', 'So what happened then'],
      [5, 9, 'Tom', 'Well the Krisher thing happened'],
    ]);
    const agent = asAgent(owner);
    const split = call(agent, 'transcript.splitSegment', {
      segmentId: '@0.0',
      sessionId: session.id,
      atText: 'the Krisher thing',
    });
    await expect(split).rejects.toThrow(
      /next turn, segment @5\.0 .*speaker "Tom".*name that segment/,
    );
    await call(agent, 'transcript.replace', {
      sessionId: session.id,
      rules: [{ find: 'Krisher', replace: 'Kreischer' }],
    });
    const log = await call(agent, 'changes.list', { sessionId: session.id, text: 'krisher' });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      text: {
        before: 'Well the Krisher thing happened',
        after: 'Well the Kreischer thing happened',
      },
    });
    expect(await call(agent, 'changes.list', { sessionId: session.id, text: 'nothing' })).toEqual(
      [],
    );
    await failsWith(call(agent, 'changes.list', { text: 'krisher' }), 'bad_request');
  });
});

describe('moment search: excluded words and stop words', () => {
  it('keeps -excluded words out of partial matches and notes a stop-word query', async () => {
    const { owner, show, session } = await studio();
    const agent = asAgent(owner);
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Stories',
      bodyMd: [
        `- Tom tells the horse story [a](@${session.id}:10-20)`,
        `- Bert rides a horse [b](@${session.id}:30-40)`,
        `- Bert alone [c](@${session.id}:50-60)`,
      ].join('\n'),
    });
    const r = await call(agent, 'moments.search', {
      showId: show.id,
      query: 'tom horse -bert',
      compact: false,
    });
    expect(r.moments.map((m) => m.startSec)).toEqual([10]);
    // Partial matches are decided on merged results and on limit alone: every page agrees.
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Again',
      bodyMd: `- Tom tells the horse story again [a](@${session.id}:10-20)\n- A horse, nothing else [d](@${session.id}:70-80)`,
    });
    const paged = (limit: number, offset = 0) =>
      call(agent, 'moments.search', { showId: show.id, query: 'tom horse story', limit, offset });
    // The two copies of 10–20 merge into one full match: a page of 1 needs no partial matches,
    // on its first page or its second.
    const [one, two] = [await paged(1), await paged(1, 1)];
    expect([one.total, two.total, one.relaxedQuery, two.relaxedQuery]).toEqual([
      1,
      1,
      undefined,
      undefined,
    ]);
    expect((await paged(5)).relaxedQuery).toBe(true);
    expect(await call(agent, 'moments.search', { showId: show.id, query: '-bert' })).toMatchObject({
      total: 0,
      note: expect.stringContaining('only excludes'),
    });
    // A summary citing the whole episode ranks below the moment itself.
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'topic',
      title: 'Summary',
      bodyMd: `Maimonides and the messiah, Maimonides again [all](@${session.id}:0-5000).\n\nMaimonides lists what the messiah must do [one](@${session.id}:3800-3900).`,
    });
    const wide = await call(agent, 'moments.search', {
      showId: show.id,
      query: 'maimonides messiah',
      compact: false,
    });
    expect(wide.moments.map((m) => m.startSec)).toEqual([3800, 0]);
    // A quoted phrase is matched literally, stop words included.
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'bit',
      title: 'Catchphrase',
      bodyMd: `- Chris says "It's just what it is" in the ad [x](@${session.id}:400-410)\n- Chris says what a day it is [y](@${session.id}:420-430)\n- Did we talk about this once [z](@${session.id}:440-450)\n- They talk about it [w](@${session.id}:460-470)`,
    });
    const quote = (query: string) =>
      call(agent, 'moments.search', { showId: show.id, query, compact: false }).then((r) =>
        r.moments.map((m) => m.startSec),
      );
    expect(await quote('"just what it is"')).toEqual([400]);
    expect(await quote('"talk about this once"')).toEqual([440]);
    // Only stop words to find: no relaxed pass that would match everything without "bert".
    const stops = await call(agent, 'moments.search', { showId: show.id, query: 'the a -bert' });
    expect(stops.relaxedQuery).toBeUndefined();
    // An excluded phrase excludes the phrase, not each of its words.
    const phrase = await call(agent, 'moments.search', {
      showId: show.id,
      query: 'horse story -"bert alone"',
      compact: false,
    });
    expect(phrase.moments.map((m) => m.startSec).sort()).toEqual([10, 30, 70]);
    expect(
      await call(agent, 'moments.search', { showId: show.id, query: 'what it is' }),
    ).toMatchObject({ total: 0, note: expect.stringContaining('common words') });
  });
});
