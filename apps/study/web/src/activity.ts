// The space's change log summarised for its overview: per day, per person or agent, what kind of
// work they did ("edited 23 pages, recorded 17 gate results") and the pages they touched most.

import type { ChangeSummary } from '@nrvo/study-server/contract';

export interface ActivityGroup {
  /** Calendar day, local time (YYYY-MM-DD). */
  day: string;
  who: string;
  /** Through an agent (MCP) rather than the web app. */
  agent: boolean;
  /** "edited 23 pages", "created 5 pages", … in order of first appearance. */
  did: string[];
  /** Wiki pages written, most-touched first (ids). */
  pageIds: string[];
  undone: number;
  /** The latest change of the group. */
  at: string;
}

type Action = readonly [verb: string, one: string, many: string];

const CREATED: Action = ['created', 'page', 'pages'];
const EDITED: Action = ['edited', 'page', 'pages'];
const OTHER: Action = ['made', 'other change', 'other changes'];

/** What a change did, as a counted noun phrase. */
function action(c: ChangeSummary): Action {
  switch (c.op) {
    case 'wiki.upsert':
    case 'wiki.patch':
    case 'wiki.move':
    case 'wiki.restore':
      return c.kind === 'create' ? CREATED : EDITED;
    case 'wiki.delete':
      return ['deleted', 'page', 'pages'];
    case 'wiki.recordGate':
      return ['recorded', 'gate result', 'gate results'];
    case 'wiki.approve':
      return ['approved', 'skill page', 'skill pages'];
    case 'documents.propose':
      return ['proposed', 'document', 'documents'];
    case 'documents.approve':
      return ['approved', 'document', 'documents'];
    case 'documents.reject':
      return ['rejected', 'document', 'documents'];
    case 'documents.withdraw':
      return ['withdrew', 'document', 'documents'];
    case 'documents.note':
      return ['triaged', 'document', 'documents'];
    case 'documents.refetch':
      return ['refetched', 'document', 'documents'];
    case 'sources.save':
      return ['changed', 'source', 'sources'];
    case 'spaces.proposeSource':
      return ['proposed', 'source', 'sources'];
    case 'knowledge.export':
      return ['exported', 'release', 'releases'];
    default:
      return OTHER;
  }
}

const dayOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

interface Building {
  day: string;
  who: string;
  agent: boolean;
  undone: number;
  at: string;
  /** Each action ("verb\0one\0many") → the entities it touched (pages once each). */
  did: Map<string, Set<string>>;
  pages: Map<string, number>;
}

/** Changes (newest first) → groups by day and actor, newest first. */
export function summariseActivity(changes: readonly ChangeSummary[]): ActivityGroup[] {
  const groups = new Map<string, Building>();
  for (const c of changes) {
    const who = c.clientName ?? c.actorName ?? 'Someone';
    const day = dayOf(new Date(c.at));
    const key = `${day}\u0000${who}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        day,
        who,
        agent: c.via === 'mcp',
        undone: 0,
        at: c.at,
        did: new Map(),
        pages: new Map(),
      };
      groups.set(key, g);
    }
    if (c.revertedAt) g.undone++;
    const a = action(c).join('\u0000');
    const ids = g.did.get(a) ?? new Set<string>();
    ids.add(c.entity === 'wiki_page' ? c.entityId : c.id);
    g.did.set(a, ids);
    if (c.entity === 'wiki_page') g.pages.set(c.entityId, (g.pages.get(c.entityId) ?? 0) + 1);
  }
  return [...groups.values()].map((g) => {
    // A page created that day counts as created, not also as edited.
    const fresh = g.did.get(CREATED.join('\u0000'));
    const changed = g.did.get(EDITED.join('\u0000'));
    if (fresh && changed) for (const id of fresh) changed.delete(id);
    return {
      day: g.day,
      who: g.who,
      agent: g.agent,
      undone: g.undone,
      at: g.at,
      did: [...g.did]
        .filter(([, ids]) => ids.size > 0)
        .map(([a, ids]) => {
          const [verb, one, many] = a.split('\u0000');
          return `${verb} ${ids.size} ${ids.size === 1 ? one : many}`;
        }),
      pageIds: [...g.pages].sort((a, b) => b[1] - a[1]).map(([id]) => id),
    };
  });
}

/** "Today", "Yesterday" or the date. */
export function dayLabel(day: string, now = new Date()): string {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dayOf(now)) return 'Today';
  if (day === dayOf(yesterday)) return 'Yesterday';
  const [yy, mm, dd] = day.split('-').map(Number);
  return new Date(yy!, mm! - 1, dd!).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: yy === now.getFullYear() ? undefined : 'numeric',
  });
}
