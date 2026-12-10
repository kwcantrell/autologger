// A space's home: its description, the topic map (with the pages that exist) and recent changes.

import type { Space } from '@autologger/study-server/contract';
import { Link } from 'wouter';
import { qk, useOp, useWikiPages } from '../api.ts';
import { LoadError, Loading, Muted, Section, when } from '../parts.tsx';

export function SpaceHome({ space }: { space: Space }) {
  const changes = useOp(qk.changes(space.id), 'changes.list', { spaceId: space.id, limit: 12 });
  const pages = useWikiPages(space.id);
  const byTitle = new Map((pages.data ?? []).map((p) => [p.title.toLowerCase(), p]));
  const hub = pages.data?.find((p) => p.kind === 'hub');
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-6">
        {space.description && <p className="max-w-prose text-si-muted">{space.description}</p>}
        <Section title="Topic map">
          {pages.error && <LoadError what="the wiki's pages" query={pages} />}
          {space.topicMap.length ? (
            <ul className="grid gap-2 sm:grid-cols-2">
              {space.topicMap.map((t) => {
                const page = byTitle.get(t.toLowerCase());
                return (
                  <li
                    key={t}
                    className="rounded-md border border-si-line bg-si-panel px-3 py-2 text-sm"
                  >
                    {page ? <Link href={`/wiki/${page.id}`}>{t}</Link> : t}
                    {pages.data && !page && (
                      <span className="ml-2 text-xs text-si-muted">no page yet</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Muted>No seed topics yet.</Muted>
          )}
          {hub && (
            <Link href={`/wiki/${hub.id}`} className="text-sm text-primary">
              Open the hub page
            </Link>
          )}
        </Section>
      </div>
      <Section title="Recent changes">
        {changes.error ? (
          <LoadError what="recent changes" query={changes} />
        ) : !changes.data ? (
          <Loading />
        ) : changes.data.length ? (
          <ul className="flex flex-col gap-2 text-sm">
            {changes.data.map((c) => (
              <li key={c.id} className="border-b border-si-line pb-2">
                <div>{c.summary}</div>
                <div className="text-xs text-si-muted">
                  {c.clientName ?? c.actorName ?? 'Someone'} · {when(c.at)}
                  {c.revertedAt && ' · undone'}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Muted>Nothing yet. Connect an agent to start reading sources.</Muted>
        )}
      </Section>
    </div>
  );
}
