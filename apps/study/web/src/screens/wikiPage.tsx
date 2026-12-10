// A wiki page: the shared header, body (WikiMarkdown with the space's resolver, document and
// recording titles) and backlinks.

import type { Space } from '@autologger/study-server/contract';
import { BacklinksSection, WikiMarkdown, WikiPageHeader } from '@autologger/ui/wiki';
import { qk, useOp } from '../api.ts';
import { QueryState } from '../parts.tsx';
import { useDocTitles, useResolver } from '../wikiData.ts';
import { useRecordingTitles } from './recordings.tsx';

export function WikiPageScreen({ space, pageId }: { space: Space; pageId: string }) {
  const page = useOp(qk.wikiPage(pageId), 'wiki.get', { pageId });
  const resolve = useResolver(space);
  const docTitle = useDocTitles(space.id);
  const sessionTitle = useRecordingTitles(space.id);
  return (
    <QueryState what="this page" query={page}>
      {(p) => (
        <article className="flex max-w-3xl flex-col gap-4">
          <WikiPageHeader page={p} />
          <WikiMarkdown
            body={p.bodyMd}
            resolve={resolve}
            docTitle={docTitle}
            sessionTitle={sessionTitle}
          />
          {p.backlinks.length > 0 && (
            <BacklinksSection backlinks={p.backlinks}>
              {p.backlinkCount > p.backlinks.length && (
                <li className="text-sm text-si-muted">
                  and {p.backlinkCount - p.backlinks.length} more
                </li>
              )}
            </BacklinksSection>
          )}
        </article>
      )}
    </QueryState>
  );
}
