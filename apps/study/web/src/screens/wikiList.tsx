// The space's wiki index: pages grouped by Study's kinds.

import { STUDY_KIND_LABEL, STUDY_KINDS } from '@autologger/study-server/kinds';
import { Link } from 'wouter';
import { useWikiPages } from '../api.ts';
import { Muted, QueryState, Section } from '../parts.tsx';

export function WikiList({ spaceId }: { spaceId: string }) {
  const pages = useWikiPages(spaceId);
  return (
    <QueryState what="the wiki" query={pages}>
      {(list) => {
        const byKind = STUDY_KINDS.map(
          (k) => [k, list.filter((p) => p.kind === k)] as const,
        ).filter(([, l]) => l.length);
        if (!byKind.length) return <Muted>No pages yet. Connect an agent to start the wiki.</Muted>;
        return (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {byKind.map(([kind, l]) => (
              <Section key={kind} title={STUDY_KIND_LABEL[kind]}>
                <ul className="flex flex-col gap-1 text-sm">
                  {l.map((p) => (
                    <li key={p.id}>
                      <Link href={`/wiki/${p.id}`}>{p.title}</Link>
                    </li>
                  ))}
                </ul>
              </Section>
            ))}
          </div>
        );
      }}
    </QueryState>
  );
}
