// Checks moved from the knowledge-graph skill's verify stage into wiki.lint and graph.entities.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asAgent, call, resetDb, setupDb, studio } from './harness.ts';

beforeAll(setupDb);
beforeEach(resetDb);

describe('wiki.lint review checks', () => {
  it('flags wide citations, tool words and uncited episode guide rows', async () => {
    const { owner, show, session } = await studio();
    const agent = asAgent(owner);
    const recap = await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'session',
      sessionId: session.id,
      title: 'Ep 1',
      bodyMd: [
        '## Summary',
        '',
        'A talk.',
        '',
        '## Main stories',
        '',
        '### The horse [00:00:00](@0-400)',
        '',
        'Dana buys a horse [00:00:10](@10-60). The transcript has the name heard as Dayna [00:01:00](@60-90).',
        '',
        '## Iconic moments',
        '',
        '- **Horse** — Dana: "I bought a horse" [00:00:10](@10-20)',
        '',
        '## Also in this episode',
        '',
        '- **Boat** — The boat [00:10:00](@600-700).',
      ].join('\n'),
    });
    expect(recap.wideCitations).toEqual([expect.stringMatching(/^400 s: The horse/)]);
    expect(recap.toolWords).toHaveLength(2);

    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'hub',
      title: 'The Show',
      bodyMd: [
        '## Summary',
        '',
        'A show.',
        '',
        '## Iconic moments',
        '',
        `- **Horse** — Dana: "I bought a horse" [00:00:10](@${session.id}:10-20)`,
        '',
        '## Episode guide',
        '',
        '| Episode | About |',
        '| --- | --- |',
        `| [[Ep 1]] | The whole hour [00:00:00](@${session.id}:0-3000) |`,
        '| [[Ep 2]] | Not cited yet |',
      ].join('\n'),
    });
    const lint = await call(agent, 'wiki.lint', { showId: show.id });
    expect(lint.counts).toMatchObject({ wideCitations: 1, toolWords: 2 });
    // The guide row may cite the whole episode; the uncited row is a layout issue.
    expect(lint.wideCitations.map((p) => p.title)).toEqual(['Ep 1']);
    expect(lint.layout.find((p) => p.title === 'The Show')!.issues).toEqual([
      'Episode guide row without a citation: Ep 2 · Not cited yet',
    ]);
  });
});

describe('graph.entities broadNames', () => {
  it('lists a name that matches a large share of topics and events', async () => {
    const { owner, show, session } = await studio();
    const agent = asAgent(owner);
    await call(agent, 'wiki.upsert', {
      showId: show.id,
      kind: 'person',
      title: 'Dana Lee',
      aliases: ['the podcast'],
      bodyMd: 'A host.',
    });
    await call(agent, 'topics.replace', {
      sessionId: session.id,
      topics: Array.from({ length: 12 }, (_, i) => ({
        startSec: i * 60,
        durationSec: 60,
        title: i < 10 ? `Back on the podcast, part ${i}` : `Dana Lee story ${i}`,
      })),
    });
    const { entities } = await call(agent, 'graph.entities', { showId: show.id });
    expect(entities[0]!.topics).toBe(12);
    expect(entities[0]!.broadNames).toEqual([
      { name: 'the podcast', alias: true, matches: 10, share: 0.83 },
    ]);
  });
});
