// The space's wiki index: every page grouped by kind, with its summary. A filter on titles,
// aliases and summaries; kind chips (kept in the URL, ?kind=, so the sidebar links to them); a
// topic filter (the pages linking to a topic's page); and, for two letters or more, the pages
// whose text holds the words (wiki.list `find`).

import type { Space } from '@autologger/study-server/contract';
import { STUDY_KIND_LABEL, type StudyKind } from '@autologger/study-server/kinds';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  NativeSelect,
  NativeSelectOption,
  ToggleGroup,
  ToggleGroupItem,
} from '@autologger/ui';
import { SearchIcon } from 'lucide-react';
import { useDeferredValue, useEffect, useId, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { type OpOutput, useOp, useWikiPages } from '../api.ts';
import { LoadError, Loading, plural, QueryState, when } from '../parts.tsx';
import { KIND_ORDER, KIND_PLURAL, ScreenHeader } from '../shell.tsx';

type ListPage = OpOutput<'wiki.list'>['pages'][number];

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const TITLE_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** wiki.list `find` wants two letters or digits in a row. */
const SEARCHABLE = /[\p{L}\p{N}]{2}/u;

export function WikiList({ space }: { space: Space }) {
  const pages = useWikiPages(space.id);
  const search = useSearch();
  const [, navigate] = useLocation();
  const params = new URLSearchParams(search);
  const kindParam = params.get('kind');
  const kind = (KIND_ORDER as readonly string[]).includes(kindParam ?? '')
    ? (kindParam as StudyKind)
    : null;
  const topic = params.get('topic') ?? '';
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim());

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(search);
    if (value) next.set(key, value);
    else next.delete(key);
    const qs = next.toString();
    navigate(qs ? `/wiki?${qs}` : '/wiki', { replace: true });
  };

  return (
    <div className="flex flex-col">
      <ScreenHeader
        title="Wiki"
        description={
          pages.data
            ? `${plural(pages.data.length, 'page')} written by agents from the space's documents, each claim citing its source.`
            : 'The pages agents wrote from the space’s documents.'
        }
      />
      <QueryState what="the wiki" query={pages}>
        {(list) =>
          list.length === 0 ? (
            <Empty className="border border-dashed border-si-line py-12">
              <EmptyHeader>
                <EmptyTitle>No pages yet</EmptyTitle>
                <EmptyDescription>
                  Connect an agent and run the research-wiki skill: it reads the approved documents
                  and writes the pages here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Index
              space={space}
              list={list}
              kind={kind}
              topic={topic}
              text={text}
              query={query}
              setText={setText}
              setKind={(k) => setParam('kind', k)}
              setTopic={(t) => setParam('topic', t)}
            />
          )
        }
      </QueryState>
    </div>
  );
}

function Index({
  space,
  list,
  kind,
  topic,
  text,
  query,
  setText,
  setKind,
  setTopic,
}: {
  space: Space;
  list: ListPage[];
  kind: StudyKind | null;
  topic: string;
  text: string;
  query: string;
  setText: (t: string) => void;
  setKind: (k: string | null) => void;
  setTopic: (t: string | null) => void;
}) {
  const filterId = useId();
  const byTitle = new Map(list.map((p) => [fold(p.title), p]));
  const topicPages = space.topicMap
    .map((t) => byTitle.get(fold(t)))
    .filter((p): p is ListPage => !!p);
  const topicPage = topicPages.find((p) => p.id === topic) ?? null;
  // The pages of a topic: its own page and every page that links to it.
  const linked = useOp(
    ['wiki', space.id, 'links-to', topic],
    'wiki.list',
    topicPage ? { showId: space.id, linksTo: topicPage.id, limit: 200 } : null,
  );
  const inTopic = topicPage
    ? new Set([topicPage.id, ...(linked.data?.pages ?? []).map((p) => p.id)])
    : null;

  const needle = fold(query);
  const matching = list.filter(
    (p) =>
      (!inTopic || inTopic.has(p.id)) &&
      (!needle || [p.title, ...p.aliases, p.summary ?? ''].some((s) => fold(s).includes(needle))),
  );
  // The chips count what the filter and topic leave, so they say where the matches are.
  const counts = new Map<string, number>();
  for (const p of matching) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  const shown = matching.filter((p) => !kind || p.kind === kind);
  const groups = KIND_ORDER.map(
    (k) => [k, shown.filter((p) => p.kind === k).sort(byTitleOrder)] as const,
  ).filter(([, l]) => l.length);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <InputGroup className="max-w-xl min-w-[min(100%,16rem)] flex-1">
            <InputGroupInput
              id={filterId}
              type="search"
              aria-label="Filter pages"
              placeholder="Filter by title, alias or summary"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <InputGroupAddon className="text-si-dim">
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
          </InputGroup>
          {topicPages.length > 0 && (
            <NativeSelect
              aria-label="Topic"
              value={topicPage ? topic : ''}
              onChange={(e) => setTopic(e.target.value || null)}
              className="w-full sm:w-72"
            >
              <NativeSelectOption value="">Every topic</NativeSelectOption>
              {topicPages.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </div>
        <div className="-mx-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
          <ToggleGroup
            aria-label="Page kind"
            variant="outline"
            size="sm"
            spacing={1}
            value={[kind ?? 'all']}
            onValueChange={(v: string[]) => {
              const next = v[0];
              if (next) setKind(next === 'all' ? null : next);
            }}
            className="flex-nowrap"
          >
            <ToggleGroupItem value="all" className="max-md:h-11">
              All <Count n={matching.length} />
            </ToggleGroupItem>
            {KIND_ORDER.filter((k) => counts.get(k) || k === kind).map((k) => (
              <ToggleGroupItem key={k} value={k} className="max-md:h-11">
                {KIND_PLURAL[k]} <Count n={counts.get(k) ?? 0} />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {topicPage && linked.error && <LoadError what="the topic's pages" query={linked} />}
      </div>

      {topicPage && !linked.data && !linked.error ? (
        <Loading label="Finding the topic’s pages…" />
      ) : groups.length ? (
        <div className="flex flex-col gap-8">
          {groups.map(([k, l]) => (
            <section key={k} aria-labelledby={`kind-${k}`} className="flex flex-col gap-1">
              <h2
                id={`kind-${k}`}
                className="m-0 flex items-baseline gap-2 border-b border-si-line pb-2 text-base font-semibold"
              >
                {KIND_PLURAL[k]}
                <span className="text-sm font-normal text-si-dim tabular-nums">{l.length}</span>
              </h2>
              <ul className="m-0 grid list-none gap-x-6 p-0 @4xl:grid-cols-2">
                {l.map((p) => (
                  <PageRow key={p.id} page={p} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <p className="m-0 py-6 text-sm text-si-muted">
          No {kind ? KIND_PLURAL[kind].toLowerCase() : 'pages'}
          {topicPage ? ` in ${topicPage.title}` : ''}
          {query ? ` match “${query}”` : ''}.
        </p>
      )}

      {SEARCHABLE.test(query) && (
        <TextMatches
          spaceId={space.id}
          query={query}
          exclude={new Set(shown.map((p) => p.id))}
          allowed={(p) => (!kind || p.kind === kind) && (!inTopic || inTopic.has(p.id))}
        />
      )}
    </div>
  );
}

const byTitleOrder = (a: ListPage, b: ListPage) => TITLE_ORDER.compare(a.title, b.title);

const Count = ({ n }: { n: number }) => (
  <span className="text-si-dim tabular-nums group-data-[pressed]:text-si-muted">{n}</span>
);

const ROW =
  'flex h-full min-w-0 flex-col gap-1 rounded-ctl px-3 py-2.5 -mx-3 no-underline outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50';

function PageRow({ page }: { page: ListPage }) {
  return (
    <li className="min-w-0">
      <Link href={`/wiki/${encodeURIComponent(page.id)}`} className={ROW}>
        <span className="font-medium break-words text-si-fg">{page.title}</span>
        {page.summary && (
          <span className="line-clamp-2 text-sm text-si-muted">{plainSummary(page.summary)}</span>
        )}
        <span className="text-xs text-si-dim">
          Revision {page.revision} · {when(page.updatedAt)}
        </span>
      </Link>
    </li>
  );
}

/** A summary as plain text: link brackets and emphasis markers dropped. */
export function plainSummary(md: string): string {
  return md
    .replace(/\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g, (_m, t: string, l?: string) =>
      (l ?? t).replace(/#claim-(\d+)$/, ''),
    )
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]+/g, '');
}

/** A matching line as plain text, from a little before the match so it shows. */
function snippet(markdown: string, query: string): string {
  const text = plainSummary(markdown)
    .replace(/\s*\{#claim-\d+\}/g, '')
    .replace(/\(@doc:[^)]*\)/g, '')
    .replace(/^\s*(?:[-*>]|#+|\d+\.)\s*/, '');
  const at = fold(text).indexOf(fold(query));
  if (at < 80) return text;
  const from = text.lastIndexOf(' ', at - 40);
  return `…${text.slice(from < 0 ? at - 40 : from + 1)}`;
}

/** Pages whose text holds the words, beyond the ones the filter already shows. */
function TextMatches({
  spaceId,
  query,
  exclude,
  allowed,
}: {
  spaceId: string;
  query: string;
  exclude: Set<string>;
  allowed: (p: ListPage) => boolean;
}) {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(t);
  }, [query]);
  const found = useOp(['wiki', spaceId, 'find', debounced], 'wiki.list', {
    showId: spaceId,
    find: debounced,
    limit: 50,
  });
  const more = (found.data?.pages ?? []).filter((p) => !exclude.has(p.id) && allowed(p));
  return (
    <section aria-labelledby="text-matches" className="flex flex-col gap-2">
      <h2
        id="text-matches"
        className="m-0 flex items-baseline gap-2 border-b border-si-line pb-2 text-base font-semibold"
      >
        Mentioned in the text
        {found.data && (
          <span className="text-sm font-normal text-si-dim tabular-nums">{more.length}</span>
        )}
      </h2>
      {found.error ? (
        <LoadError what="the text search" query={found} />
      ) : !found.data || debounced !== query ? (
        <Loading label="Searching the pages’ text…" />
      ) : more.length ? (
        <ul className="m-0 grid list-none gap-x-6 p-0 @4xl:grid-cols-2">
          {more.map((p) => (
            <li key={p.id} className="min-w-0">
              <Link href={`/wiki/${encodeURIComponent(p.id)}`} className={ROW}>
                <span className="font-medium break-words text-si-fg">{p.title}</span>
                {p.lines?.[0] && (
                  <span className="line-clamp-2 text-sm text-si-muted">
                    {snippet(p.lines[0].markdown, query)}
                  </span>
                )}
                <span className="text-xs text-si-dim">
                  {STUDY_KIND_LABEL[p.kind as StudyKind] ?? p.kind}
                  {p.lines && p.lines.length > 1 ? ` · ${p.lines.length} lines` : ''}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-si-muted">No other page mentions “{query}”.</p>
      )}
    </section>
  );
}
