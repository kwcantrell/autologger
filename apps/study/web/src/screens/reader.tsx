// The document reader: the latest snapshot's sections, read on page by page (appended), its
// outline as a table of contents, and the quote a citation points at highlighted.
// URL: /documents/<id>?from=<section>&quote=…&prefix=…&suffix=… (all optional).

import type { Space } from '@autologger/study-server/contract';
import { Button } from '@autologger/ui';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'wouter';
import { type OpOutput, qk, rpc, useOp } from '../api.ts';
import { LoadError, Loading, Muted, when } from '../parts.tsx';

type Read = OpOutput<'documents.read'>;
type Section = Read['sections'][number];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Where a quote sits in the loaded sections: offsets into one section's original text. */
export interface QuoteHit {
  path: string;
  start: number;
  end: number;
}

/**
 * The quote's first occurrence (any run of whitespace matches any other), preferring one whose
 * text before and after matches `prefix` / `suffix` when the quote occurs more than once.
 */
export function findQuote(
  sections: readonly Pick<Section, 'path' | 'text'>[],
  quote: string,
  prefix?: string | null,
  suffix?: string | null,
): QuoteHit | null {
  const words = quote.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const re = new RegExp(words.map(escapeRe).join('\\s+'), 'g');
  const hits: (QuoteHit & { text: string })[] = [];
  for (const s of sections)
    for (const m of s.text.matchAll(re))
      hits.push({ path: s.path, start: m.index, end: m.index + m[0].length, text: s.text });
  const pre = prefix ? squash(prefix) : '';
  const suf = suffix ? squash(suffix) : '';
  const best =
    (pre || suf) && hits.length > 1
      ? hits.find(
          (h) =>
            (!pre || squash(h.text.slice(0, h.start)).endsWith(pre)) &&
            (!suf || squash(h.text.slice(h.end)).startsWith(suf)),
        )
      : undefined;
  const hit = best ?? hits[0];
  return hit ? { path: hit.path, start: hit.start, end: hit.end } : null;
}

export function DocumentReader({ documentId }: { space: Space; documentId: string }) {
  const [params] = useSearchParams();
  const from = params.get('from');
  const quote = params.get('quote');
  const prefix = params.get('prefix');
  const suffix = params.get('suffix');

  // Where the cited quote is in the latest snapshot (and whether it moved, changed or is gone).
  const located = useOp(
    [...qk.document(documentId), 'locate', quote, prefix, suffix],
    'documents.locate',
    quote
      ? {
          documentId,
          exact: quote,
          prefix: prefix ?? undefined,
          suffix: suffix ?? undefined,
        }
      : null,
  );
  const locating = !!quote && located.isPending;
  // Open at ?from=, else at the quote's section, else at the start.
  const start = from ?? located.data?.sectionPath ?? null;

  const read = useInfiniteQuery({
    queryKey: [...qk.document(documentId), start ?? ''],
    queryFn: ({ pageParam }) =>
      rpc('documents.read', { documentId, fromSection: pageParam ?? undefined, maxChars: 60_000 }),
    initialPageParam: start as string | null,
    enabled: !locating,
    getNextPageParam: (last: Read) => last.nextSection,
    placeholderData: keepPreviousData,
    // The worker fetches a new document shortly after approval: poll until it has.
    refetchInterval: (q) => (q.state.data && !q.state.data.pages[0]?.snapshot ? 4000 : false),
  });

  const pages = read.data?.pages;
  const sections = useMemo(() => pages?.flatMap((p) => p.sections) ?? [], [pages]);
  const marks = useMemo((): QuoteHit[] => {
    if (!quote) return [];
    const loc = located.data;
    if (loc && loc.start !== null && loc.end !== null) {
      // Offsets are into the snapshot's whole text: mark the part inside each loaded section.
      const sameSnapshot = !pages?.[0]?.snapshot || pages[0].snapshot.id === loc.snapshotId;
      if (sameSnapshot)
        return sections
          .filter((x) => x.start < loc.end! && x.end > loc.start!)
          .map((x) => ({
            path: x.path,
            start: Math.max(loc.start!, x.start) - x.start,
            end: Math.min(loc.end!, x.end) - x.start,
          }));
    }
    if (loc?.status === 'gone') return [];
    // documents.locate failed (or another snapshot): match in the loaded text instead.
    const hit = findQuote(sections, quote, prefix, suffix);
    return hit ? [hit] : [];
  }, [sections, pages, located.data, quote, prefix, suffix]);
  const at = marks[0] ? `${marks[0].path}:${marks[0].start}` : null;
  const markRef = useRef<HTMLElement>(null);
  // Scroll again when the quote or its place changes (a new citation opened in the same reader).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `quote` is the trigger, not an input
  useEffect(() => {
    if (at) markRef.current?.scrollIntoView({ block: 'center' });
  }, [quote, at]);

  if (read.error && !pages) return <LoadError what="this document" query={read} />;
  if (!pages?.[0]) return <Loading label={locating ? 'Finding the quote…' : undefined} />;
  const d = pages[0];
  const last = pages[pages.length - 1]!;
  const loaded = new Set(sections.map((s) => s.path));
  const base = `/documents/${encodeURIComponent(documentId)}`;

  const toc = d.outline.length > 1 && (
    <ol className="flex flex-col gap-1 text-sm">
      {d.outline.map((o) => (
        <li key={o.path} style={{ paddingLeft: `${Math.max(0, o.level - 1) * 0.75}rem` }}>
          {loaded.has(o.path) ? (
            <a href={`#section-${o.path}`} className="text-si-muted hover:text-si-fg">
              {o.heading || o.path}
            </a>
          ) : (
            <Link
              href={`${base}?from=${encodeURIComponent(o.path)}`}
              className="text-si-muted hover:text-si-fg"
            >
              {o.heading || o.path}
            </Link>
          )}
        </li>
      ))}
    </ol>
  );

  return (
    <div className="grid gap-6 @4xl:grid-cols-[16rem_minmax(0,1fr)]">
      {toc && (
        <>
          <details className="rounded-md border border-si-line bg-si-panel p-3 @4xl:hidden">
            <summary className="cursor-pointer text-sm font-medium">Contents</summary>
            <nav aria-label="Contents" className="mt-2">
              {toc}
            </nav>
          </details>
          <nav
            aria-label="Contents"
            className="sticky top-0 max-h-[calc(100dvh-var(--topbar-h)-4rem)] self-start overflow-y-auto @max-4xl:hidden"
          >
            {toc}
          </nav>
        </>
      )}
      <article className={`flex max-w-3xl flex-col gap-4 ${toc ? '' : '@4xl:col-span-2'}`}>
        <div>
          <h2 className="text-xl font-semibold text-balance">
            {d.document.title ?? d.document.url}
          </h2>
          <a
            href={d.document.url}
            target="_blank"
            rel="noreferrer"
            className="break-all text-sm text-primary"
          >
            {d.document.url}
          </a>
          {d.snapshot && (
            <div className="text-xs text-si-muted">
              Snapshot fetched {when(d.snapshot.fetchedAt)}
            </div>
          )}
        </div>
        {!d.snapshot &&
          (d.document.fetchError ? (
            <p role="alert" className="text-sm text-destructive">
              Fetching failed: {d.document.fetchError}
            </p>
          ) : (
            <Muted>Not fetched yet: the worker is on it.</Muted>
          ))}
        {quote && d.snapshot && (
          <QuoteNotice
            quote={quote}
            status={located.data?.status}
            found={marks.length > 0}
            partial={!!last.nextSection || !!start}
          />
        )}
        {start && start !== d.outline[0]?.path && (
          <Link
            href={d.outline[0] ? `${base}?from=${encodeURIComponent(d.outline[0].path)}` : base}
            className="text-sm text-primary"
          >
            Read from the start
          </Link>
        )}
        {sections.map((s) => (
          <section key={s.path} id={`section-${s.path}`} className="flex flex-col gap-1">
            {s.heading && (
              <h3 className="font-semibold">
                <span className="mr-2 text-si-muted">{s.path}</span>
                {s.heading}
              </h3>
            )}
            <p className="whitespace-pre-wrap leading-relaxed">
              <Marked text={s.text} mark={marks.find((m) => m.path === s.path)}>
                {marks[0]?.path === s.path ? markRef : undefined}
              </Marked>
            </p>
          </section>
        ))}
        {read.error && <LoadError what="the next part" query={read} />}
        {read.hasNextPage && (
          <Button
            variant="outline"
            disabled={read.isFetchingNextPage}
            onClick={() => read.fetchNextPage()}
          >
            {read.isFetchingNextPage ? 'Loading…' : 'Continue reading'}
          </Button>
        )}
      </article>
    </div>
  );
}

/** A section's text with one range marked (whitespace kept: the parent is pre-wrap). */
function Marked({
  text,
  mark,
  children: ref,
}: {
  text: string;
  mark: QuoteHit | undefined;
  children?: RefObject<HTMLElement | null>;
}) {
  if (!mark) return <>{text}</>;
  return (
    <>
      {text.slice(0, mark.start)}
      <mark ref={ref} className="rounded bg-primary/30 text-si-fg">
        {text.slice(mark.start, mark.end)}
      </mark>
      {text.slice(mark.end)}
    </>
  );
}

/** What happened to the cited quote: moved, reworded or gone (nothing when it is as cited). */
function QuoteNotice({
  quote,
  status,
  found,
  partial,
}: {
  quote: string;
  /** From documents.locate; undefined when it failed (the loaded text was searched instead). */
  status: 'same' | 'moved' | 'changed' | 'gone' | undefined;
  found: boolean;
  partial: boolean;
}) {
  let text: string | null = null;
  if (status === 'moved')
    text = 'The quoted passage has moved to another section since it was cited.';
  else if (status === 'changed')
    text = 'The wording has changed since it was cited: the closest passage is highlighted.';
  else if (status === 'gone' || (status === undefined && !found))
    text = `The quoted passage “${quote}” is no longer in this document${
      status === undefined && partial ? ' (only the part loaded so far was searched)' : ''
    }.`;
  if (!text) return null;
  return (
    <p role="status" className="rounded-md border border-si-line bg-si-panel p-3 text-sm">
      {text}
    </p>
  );
}
