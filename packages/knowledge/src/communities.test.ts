import { describe, expect, it } from 'vitest';
import { detectCommunities, type WeightedEdge } from './communities.ts';

const clique = (ids: string[]): WeightedEdge[] =>
  ids.flatMap((a, i) => ids.slice(i + 1).map((b) => ({ a, b, w: 1 })));

describe('detectCommunities', () => {
  it('finds two cliques joined by one edge, and leaves an isolated node alone', () => {
    const left = ['a1', 'a2', 'a3', 'a4'];
    const right = ['b1', 'b2', 'b3', 'b4'];
    const r = detectCommunities(
      [...left, ...right, 'z'],
      [...clique(left), ...clique(right), { a: 'a1', b: 'b1', w: 1 }],
    );
    expect(r.communities).toEqual([left, right, ['z']]);
    expect(r.modularity).toBeGreaterThan(0.3);
  });

  it('is deterministic whatever the input order', () => {
    const edges = [
      ...clique(['p', 'q', 'r']),
      ...clique(['s', 't', 'u']),
      { a: 'r', b: 's', w: 0.5 },
    ];
    const one = detectCommunities(['u', 't', 's', 'r', 'q', 'p'], edges);
    const two = detectCommunities(['p', 'q', 'r', 's', 't', 'u'], [...edges].reverse());
    expect(one).toEqual(two);
  });

  it('a higher resolution splits a loose group', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const edges = [
      ...clique(['a', 'b', 'c']),
      ...clique(['d', 'e', 'f']),
      { a: 'c', b: 'd', w: 1 },
      { a: 'a', b: 'f', w: 1 },
    ];
    expect(detectCommunities(ids, edges, 0.1).communities).toHaveLength(1);
    expect(detectCommunities(ids, edges, 1).communities).toHaveLength(2);
  });

  it('never returns a community whose members are not connected', () => {
    const r = detectCommunities(
      ['a', 'b', 'c', 'd'],
      [
        { a: 'a', b: 'b', w: 1 },
        { a: 'c', b: 'd', w: 1 },
      ],
    );
    for (const c of r.communities) expect(c).toHaveLength(2);
  });

  it('handles an empty graph', () => {
    expect(detectCommunities([], [])).toEqual({ communities: [], modularity: 0 });
  });
});
