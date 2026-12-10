import type { ChangeSummary } from '@autologger/study-server/contract';
import { describe, expect, it } from 'vitest';
import { dayLabel, summariseActivity } from './activity.ts';

let n = 0;
const change = (c: Partial<ChangeSummary>): ChangeSummary => ({
  id: `chg_${n++}`,
  at: '2026-12-10T12:00:00Z',
  op: 'wiki.patch',
  entity: 'wiki_page',
  entityId: 'wiki_a',
  kind: 'update',
  summary: '',
  via: 'mcp',
  clientName: 'research run',
  actorName: 'dev',
  revertedAt: null,
  ...c,
});

describe('summariseActivity', () => {
  it('counts pages once and does not count a new page as edited', () => {
    const [g, ...rest] = summariseActivity([
      change({ entityId: 'wiki_a' }),
      change({ entityId: 'wiki_a' }),
      change({ entityId: 'wiki_b' }),
      change({ entityId: 'wiki_b', op: 'wiki.upsert', kind: 'create' }),
      change({ op: 'wiki.recordGate', entity: 'wiki_gate_result', entityId: 'g1' }),
      change({ op: 'wiki.recordGate', entity: 'wiki_gate_result', entityId: 'g2' }),
    ]);
    expect(rest).toEqual([]);
    expect(g!.did).toEqual(['edited 1 page', 'created 1 page', 'recorded 2 gate results']);
    expect(g!.pageIds).toEqual(['wiki_a', 'wiki_b']);
    expect(g!.agent).toBe(true);
  });

  it('groups by actor and day', () => {
    const groups = summariseActivity([
      change({
        clientName: null,
        actorName: 'Ana',
        via: 'web',
        op: 'sources.save',
        entity: 'doc_source',
      }),
      change({}),
      change({ at: '2026-12-01T12:00:00Z' }),
    ]);
    expect(groups.map((g) => [g.who, g.did])).toEqual([
      ['Ana', ['changed 1 source']],
      ['research run', ['edited 1 page']],
      ['research run', ['edited 1 page']],
    ]);
  });
});

describe('dayLabel', () => {
  it('names today and yesterday', () => {
    const now = new Date(2026, 11, 10, 15);
    expect(dayLabel('2026-12-10', now)).toBe('Today');
    expect(dayLabel('2026-12-09', now)).toBe('Yesterday');
    expect(dayLabel('2026-12-01', now)).not.toMatch(/Today|Yesterday/);
  });
});
