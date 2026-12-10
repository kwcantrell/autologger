// `[[Title]]` resolution as the server does it (case-insensitive, titles before aliases, a page's
// own wiki before its team's), as a pure function of the page lists the variant has loaded.

import { normTitle } from '@autologger/knowledge/contract';
import type { ResolvedPage, WikiResolver } from './shared';

/** What resolution needs of a page: its id, title and aliases. */
export interface NamedPage {
  id: string;
  title: string;
  aliases: readonly string[];
}

/** Normalised title or alias → page, titles winning over aliases. */
export function pageNames(pages: readonly NamedPage[]): Map<string, ResolvedPage> {
  const map = new Map<string, ResolvedPage>();
  for (const p of pages) map.set(normTitle(p.title), { id: p.id, title: p.title });
  for (const p of pages)
    for (const a of p.aliases)
      if (!map.has(normTitle(a))) map.set(normTitle(a), { id: p.id, title: p.title });
  return map;
}

/**
 * A resolver over `pages` (the wiki's own pages), then `teamPages` (its team's shared wiki; empty
 * for a team wiki), then — for a team wiki — `spaceLists`, the page lists of the team's spaces,
 * where a name only one space uses links down to that space's page.
 */
export function buildResolver(
  pages: readonly NamedPage[],
  teamPages: readonly NamedPage[] = [],
  spaceLists: readonly (readonly NamedPage[])[] = [],
): WikiResolver {
  const down = new Map<string, ResolvedPage | null>();
  for (const list of spaceLists)
    for (const [n, p] of pageNames(list)) down.set(n, down.has(n) ? null : p);
  const map = new Map([
    ...[...down].filter((e): e is [string, ResolvedPage] => e[1] !== null),
    ...pageNames(teamPages),
    ...pageNames(pages),
  ]);
  return (title: string) => map.get(normTitle(title)) ?? null;
}
