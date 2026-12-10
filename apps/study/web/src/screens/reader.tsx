// The document reader: the latest snapshot's sections, read on page by page (appended), its
// outline as a table of contents, and the quote a citation points at highlighted.
// URL: /documents/<id>?from=<section>&quote=…&prefix=…&suffix=… (all optional).

import type { Space } from '@autologger/study-server/contract';
import { Button } from '@autologger/ui';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'wouter';
import { type OpOutput, qk, rpc } from '../api.ts';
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

  const read = useInfiniteQuery({
    queryKey: [...qk.document(documentId), from ?? ''],
    queryFn: ({ pageParam }) =>
      rpc('documents.read', { documentId, fromSection: pageParam ?? undefined, maxChars: 60_000 }),
    initialPageParam: from as string | null,
    getNextPageParam: (last: Read) => last.nextSection,
    placeholderData: keepPreviousData,
    // The worker fetches a new document shortly after approval: poll until it has.
    refetchInterval: (q) => (q.state.data && !q.state.data.pages[0]?.snapshot ? 4000 : false),
  });

  const pages = read.data?.pages;
  const sections = useMemo(() => pages?.flatMap((p) => p.sections) ?? [], [pages]);
  const hit = useMemo(
    () => (quote ? findQuote(sections, quote, prefix, suffix) : null),
    [sections, quote, prefix, suffix],
  );
  const at = hit ? `${hit.path}:${hit.start}` : null;
  const markRef = useRef<HTMLElement>(null);
  // Scroll again when the quote or its place changes (a new citation opened in the same reader).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `quote` is the trigger, not an input
  useEffect(() => {
    if (at) markRef.current?.scrollIntoView({ block: 'center' });
  }, [quote, at]);

  if (read.error && !pages) return <LoadError what="this document" query={read} />;
  if (!pages?.[0]) return <Loading />;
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
    <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
      {toc && (
        <>
          <details className="rounded-md border border-si-line bg-si-panel p-3 lg:hidden">
            <summary className="cursor-pointer text-sm font-medium">Contents</summary>
            <nav aria-label="Contents" className="mt-2">
              {toc}
            </nav>
          </details>
          <nav
            aria-label="Contents"
            className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] self-start overflow-y-auto lg:block"
          >
            {toc}
          </nav>
        </>
      )}
      <article className={`flex max-w-3xl flex-col gap-4 ${toc ? '' : 'lg:col-span-2'}`}>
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
        {quote && !hit && d.snapshot && (
          <p role="status" className="rounded-md border border-si-line bg-si-panel p-3 text-sm">
            The quoted passage “{quote}” was not found{' '}
            {last.nextSection ? 'in the part of the document loaded so far' : 'on this page'}. The
            document may have changed since it was cited.
          </p>
        )}
        {from && (
          <Link href={base} className="text-sm text-primary">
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
              {hit?.path === s.path ? (
                <>
                  {s.text.slice(0, hit.start)}
                  <mark ref={markRef} className="rounded bg-primary/30 text-si-fg">
                    {s.text.slice(hit.start, hit.end)}
                  </mark>
                  {s.text.slice(hit.end)}
                </>
              ) : (
                s.text
              )}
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
