// Data the wiki views take as props: the `[[link]]` resolver (the space's pages, then its team's
// shared wiki, as the server resolves them) and document titles for `@doc:` citations.

import type { Space } from '@autologger/study-server/contract';
import { buildResolver, type DocTitle, type WikiResolver } from '@autologger/ui/wiki';
import { useMemo } from 'react';
import { qk, useOp, useTeamWikiPages, useWikiPages } from './api.ts';

export function useResolver(space: Pick<Space, 'id' | 'teamId'>): WikiResolver {
  const own = useWikiPages(space.id);
  const team = useTeamWikiPages(space.teamId);
  return useMemo(() => buildResolver(own.data ?? [], team.data ?? []), [own.data, team.data]);
}

/** Every document of the space (any status), for citation titles. */
export const useAllDocuments = (spaceId: string) =>
  useOp(qk.documents(spaceId, 'all'), 'documents.list', { spaceId, limit: 200 });

export function useDocTitles(spaceId: string): DocTitle {
  const docs = useAllDocuments(spaceId);
  return useMemo(() => {
    if (!docs.data) return () => (docs.isError ? null : undefined);
    const titles = new Map(docs.data.documents.map((d) => [d.id, d.title ?? d.url]));
    return (docId: string) => titles.get(docId) ?? null;
  }, [docs.data, docs.isError]);
}
