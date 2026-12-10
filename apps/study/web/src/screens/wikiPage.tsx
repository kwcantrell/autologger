// A wiki page as a reading view: the shared header, what the page holds (claims, citations, its
// hub), the body at a reading measure with an "On this page" list beside it (above it on narrow
// screens), and what it connects to: the pages it links, the documents it cites and the pages
// linking here. Everything comes from wiki.get and the space's page and document lists.

import type { Space } from '@autologger/study-server/contract';
import { STUDY_KIND_LABEL, type StudyKind } from '@autologger/study-server/kinds';
import { Collapsible, CollapsibleContent, CollapsibleSummary, cn } from '@autologger/ui';
import {
  BacklinksSection,
  type DocTitle,
  WikiMarkdown,
  WikiPageHeader,
  type WikiResolver,
} from '@autologger/ui/wiki';
import { ChevronRight } from 'lucide-react';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { type OpOutput, qk, useOp, useWikiPages } from '../api.ts';
import { plural, QueryState, useDocumentTitle } from '../parts.tsx';
import { KIND_PLURAL } from '../shell.tsx';
import { useDocTitles, useResolver } from '../wikiData.ts';
import {
  CLAIM_ANCHOR,
  type PageFacts,
  pageFacts,
  readableClaimLinks,
  slug,
  withFragments,
} from '../wikiText.ts';
import { useRecordingTitles } from './recordings.tsx';

type Page = OpOutput<'wiki.get'>;

export function WikiPageScreen({ space, pageId }: { space: Space; pageId: string }) {
  const page = useOp(qk.wikiPage(pageId), 'wiki.get', { pageId });
  const spaceResolve = useResolver(space);
  const resolve = useMemo(() => withFragments(spaceResolve), [spaceResolve]);
  const docTitle = useDocTitles(space.id);
  const sessionTitle = useRecordingTitles(space.id);
  return (
    <QueryState what="this page" query={page}>
      {(p) => (
        <WikiPageView
          page={p}
          spaceId={space.id}
          resolve={resolve}
          docTitle={docTitle}
          sessionTitle={sessionTitle}
        />
      )}
    </QueryState>
  );
}

interface Heading {
  id: string;
  text: string;
  level: 2 | 3;
}

function WikiPageView({
  page,
  spaceId,
  resolve,
  docTitle,
  sessionTitle,
}: {
  page: Page;
  spaceId: string;
  resolve: WikiResolver;
  docTitle: DocTitle;
  sessionTitle: (id: string) => string | null | undefined;
}) {
  const body = useMemo(() => readableClaimLinks(page.bodyMd, page.title), [page]);
  const facts = useMemo(() => pageFacts(page.bodyMd), [page.bodyMd]);
  const articleRef = useRef<HTMLElement>(null);
  const headings = useAnchors(articleRef, page.id);
  const active = useActiveHeading(headings);
  const kind = page.kind as StudyKind;
  const toc = headings.length >= 3 ? headings : [];
  useDocumentTitle(page.title);

  return (
    <div
      className={cn(
        'grid max-w-[62rem] gap-x-12 gap-y-6',
        toc.length > 0 && '@5xl:grid-cols-[minmax(0,1fr)_14rem]',
      )}
    >
      <article ref={articleRef} className="flex min-w-0 max-w-[75ch] flex-col gap-5">
        <nav aria-label="Breadcrumb" className="-mb-2 text-sm">
          <ol className="m-0 flex list-none flex-wrap items-center gap-1 p-0 text-si-muted">
            <li>
              <Link href="/wiki" className="hover:text-si-fg">
                Wiki
              </Link>
            </li>
            <li aria-hidden className="flex">
              <ChevronRight className="size-3.5 text-si-dim" />
            </li>
            <li>
              <Link href={`/wiki?kind=${kind}`} className="hover:text-si-fg">
                {KIND_PLURAL[kind] ?? page.kind}
              </Link>
            </li>
          </ol>
        </nav>
        <div className="flex flex-col gap-3">
          <WikiPageHeader page={page} />
          <FactsLine facts={facts} page={page} />
        </div>

        {toc.length > 0 && (
          <Collapsible className="rounded-card border border-si-line bg-si-panel px-4 py-3 @5xl:hidden">
            <CollapsibleSummary className="text-sm font-semibold text-si-fg">
              On this page
            </CollapsibleSummary>
            <CollapsibleContent className="pt-2">
              <Contents headings={toc} active={active} />
            </CollapsibleContent>
          </Collapsible>
        )}

        {/* Keyed by revision: useAnchors edits this DOM (ids, claim fields), so a new revision
            renders fresh rather than reconciling into the edited nodes. */}
        <div key={page.revision}>
          <WikiMarkdown
            body={body}
            resolve={resolve}
            docTitle={docTitle}
            sessionTitle={sessionTitle}
            className={cn(
              'text-[15px] leading-[1.7]',
              '[&_h2]:mt-8 [&_h2]:border-b [&_h2]:border-si-line [&_h2]:pb-1.5 [&_h3]:mt-6',
              '[&_h2]:scroll-mt-6 [&_h3]:scroll-mt-6 [&_li]:scroll-mt-6 [&_li]:my-1.5',
              '[&_[data-claim-fields]]:text-[0.8125rem] [&_[data-claim-fields]]:text-si-muted [&_[data-claim-fields=contested]]:text-si-fg',
              '[&_li[data-target]]:-mx-2 [&_li[data-target]]:rounded-ctl [&_li[data-target]]:bg-(--sel-bg) [&_li[data-target]]:px-2 [&_li[data-target]]:shadow-[inset_0_0_0_1px_var(--sel-line)]',
            )}
          />
        </div>

        <Connections
          page={page}
          facts={facts}
          spaceId={spaceId}
          resolve={resolve}
          docTitle={docTitle}
        />
      </article>

      {toc.length > 0 && (
        <aside className="@max-5xl:hidden">
          <nav
            aria-label="On this page"
            className="sticky top-0 flex max-h-[calc(100dvh-var(--topbar-h)-4rem)] flex-col gap-2 overflow-y-auto pt-1"
          >
            <h2 className={LIST_HEADING}>On this page</h2>
            <Contents headings={toc} active={active} />
          </nav>
        </aside>
      )}
    </div>
  );
}

/** Claims, citations, documents and backlinks, in one quiet line under the title. */
function FactsLine({ facts, page }: { facts: PageFacts; page: Page }) {
  const parts: React.ReactNode[] = [];
  if (facts.claims) {
    const contested = facts.claimStatus.contested ?? 0;
    const superseded = facts.claimStatus.superseded ?? 0;
    const notes = [
      contested ? `${contested} contested` : '',
      superseded ? `${superseded} superseded` : '',
    ].filter(Boolean);
    parts.push(
      <span key="claims">
        <a href="#claims" className="text-si-fg hover:text-si-accent">
          {plural(facts.claims, 'claim')}
        </a>
        {notes.length > 0 && <span> ({notes.join(', ')})</span>}
      </span>,
    );
  }
  if (facts.citations)
    parts.push(
      <span key="cites">
        {plural(facts.citations, 'quote citation')} from {plural(facts.docIds.length, 'document')}
      </span>,
    );
  if (page.backlinkCount)
    parts.push(<span key="back">linked from {plural(page.backlinkCount, 'page')}</span>);
  if (!parts.length) return null;
  return (
    <p className="m-0 flex flex-wrap gap-x-2 gap-y-1 text-sm text-si-muted">
      {parts.map((p, i) => (
        <span key={(p as { key: string }).key} className="flex gap-2">
          {i > 0 && (
            <span aria-hidden className="text-si-dim">
              ·
            </span>
          )}
          {p}
        </span>
      ))}
    </p>
  );
}

function Contents({ headings, active }: { headings: Heading[]; active: string | null }) {
  return (
    <ol className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm">
      {headings.map((h) => (
        <li key={h.id} className={h.level === 3 ? 'pl-3' : ''}>
          <a
            href={`#${h.id}`}
            aria-current={active === h.id ? 'location' : undefined}
            className={cn(
              'block rounded-ctl border-l-2 border-transparent px-2 py-1 text-si-muted max-md:py-2.5 outline-none hover:text-si-fg focus-visible:ring-[3px] focus-visible:ring-ring/50',
              active === h.id && 'border-si-accent text-si-fg',
            )}
          >
            {h.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

/** Links out, cited documents and backlinks: where to read on. */
function Connections({
  page,
  facts,
  spaceId,
  resolve,
  docTitle,
}: {
  page: Page;
  facts: PageFacts;
  spaceId: string;
  resolve: WikiResolver;
  docTitle: DocTitle;
}) {
  const pages = useWikiPages(spaceId);
  const kindOf = new Map((pages.data ?? []).map((p) => [p.id, p.kind]));
  const out = facts.links
    .map((t) => ({ target: t, page: resolve(t) }))
    .filter((l) => l.page?.id !== page.id);
  if (!out.length && !facts.docIds.length && !page.backlinks.length) return null;
  return (
    <div className="mt-6 flex flex-col gap-6 border-t border-si-line pt-6">
      {(out.length > 0 || facts.docIds.length > 0) && (
        <div className="grid gap-6 @3xl:grid-cols-2">
          {out.length > 0 && (
            <section aria-labelledby="links-to" className="flex min-w-0 flex-col gap-2">
              <h2 id="links-to" className={LIST_HEADING}>
                Links to
              </h2>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {out.map(({ target, page: p }) => (
                  <li key={target} className="flex min-w-0 items-baseline gap-2">
                    {p ? (
                      <>
                        <Link
                          href={`/wiki/${encodeURIComponent(p.id)}`}
                          className="min-w-0 truncate text-si-fg underline decoration-(--si-line-strong) underline-offset-2 hover:text-si-accent"
                        >
                          {p.title}
                        </Link>
                        {kindOf.get(p.id) && (
                          <span className="shrink-0 text-xs text-si-dim">
                            {STUDY_KIND_LABEL[kindOf.get(p.id) as StudyKind] ?? kindOf.get(p.id)}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="min-w-0 truncate text-si-dim">
                        {target} <span className="text-xs">(no page yet)</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {facts.docIds.length > 0 && (
            <section aria-labelledby="cited-documents" className="flex min-w-0 flex-col gap-2">
              <h2 id="cited-documents" className={LIST_HEADING}>
                Cited documents
              </h2>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {facts.docIds.map((id) => {
                  const title = docTitle(id);
                  return (
                    <li key={id} className="min-w-0">
                      <Link
                        href={`/documents/${encodeURIComponent(id)}`}
                        className={cn(
                          'line-clamp-2 underline decoration-(--si-line-strong) underline-offset-2 hover:text-si-accent',
                          title === null ? 'text-si-dim' : 'text-si-fg',
                        )}
                      >
                        {title === undefined ? 'Loading…' : (title ?? 'Unknown document')}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      )}
      {page.backlinks.length > 0 && (
        <BacklinksSection backlinks={page.backlinks}>
          {page.backlinkCount > page.backlinks.length && (
            <li className="text-sm text-si-muted">
              and {page.backlinkCount - page.backlinks.length} more
            </li>
          )}
        </BacklinksSection>
      )}
    </div>
  );
}

const LIST_HEADING = 'm-0 scroll-mt-6 text-xs font-semibold tracking-wide text-si-dim uppercase';

/**
 * Gives the article's h2/h3 headings ids (for the contents list and `#links`; a heading that has
 * one keeps it) and each claim's list item its `{#claim-N}` anchor as id. The marker leaves the
 * text, and the claim's fields ("— status: …; applies: …; checked: …;") move into a quieter span.
 * Then scrolls to the URL's hash. Runs after every render: the body re-renders as titles load.
 */
function useAnchors(ref: RefObject<HTMLElement | null>, pageId: string): Heading[] {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const scrolledTo = useRef<string | null>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const taken = new Set<string>();
    const found: Heading[] = [];
    for (const h of root.querySelectorAll<HTMLElement>('h2, h3')) {
      const text = h.textContent?.trim() ?? '';
      const id = h.id || slug(text, taken);
      taken.add(id);
      h.id = id;
      found.push({ id, text, level: h.tagName === 'H3' ? 3 : 2 });
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const fields: Text[] = [];
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const m = CLAIM_ANCHOR.exec(n.data);
      if (m) {
        const li = n.parentElement?.closest('li');
        if (li && !li.id) li.id = m[1]!;
        n.data = n.data.replace(CLAIM_ANCHOR, '');
      }
      if (
        !n.parentElement?.closest('[data-claim-fields]') &&
        n.parentElement?.closest('li[id^="claim-"]') &&
        CLAIM_FIELDS.test(n.data)
      )
        fields.push(n);
    }
    for (const n of fields) {
      const tail = n.splitText(n.data.search(CLAIM_FIELDS));
      const span = document.createElement('span');
      span.dataset.claimFields = /status\s*:\s*(\w+)/i.exec(tail.data)?.[1]?.toLowerCase() ?? '';
      tail.replaceWith(span);
      span.append(tail);
    }
    setHeadings((prev) =>
      prev.length === found.length && prev.every((h, i) => h.id === found[i]!.id) ? prev : found,
    );
    const key = `${pageId}${location.hash}`;
    if (location.hash && scrolledTo.current !== key) {
      if (scrollToHash(root)) scrolledTo.current = key;
    }
  });

  // A link to a claim on this same page changes only the hash (no new route): follow it.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a[href*="#"]');
      if (!a) return;
      setTimeout(() => scrollToHash(root), 0);
    };
    const onHash = () => scrollToHash(root);
    root.addEventListener('click', onClick);
    window.addEventListener('hashchange', onHash);
    return () => {
      root.removeEventListener('click', onClick);
      window.removeEventListener('hashchange', onHash);
    };
  }, [ref]);

  return headings;
}

/** Where a claim's fields start: " — status:" (an em or en dash, or one or two hyphens). */
const CLAIM_FIELDS = /\s(?:—|–|--?)\s*status\s*:/i;

function scrollToHash(root: HTMLElement): boolean {
  const id = decodeURIComponent(location.hash.slice(1));
  if (!id) return false;
  const el = root.ownerDocument.getElementById(id);
  if (!el || !root.contains(el)) return false;
  for (const old of root.querySelectorAll('[data-target]')) old.removeAttribute('data-target');
  if (el.tagName === 'LI') el.setAttribute('data-target', '');
  el.scrollIntoView({ block: el.tagName === 'LI' ? 'center' : 'start' });
  return true;
}

/** The heading the reader is in: the last one above the top fifth of the scroll area. */
function useActiveHeading(headings: Heading[]): string | null {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const scroller = document.getElementById('study-main');
    if (!scroller || !headings.length) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.2;
      let current: string | null = headings[0]!.id;
      for (const h of headings) {
        const el = document.getElementById(h.id);
        if (el && el.getBoundingClientRect().top <= top) current = h.id;
      }
      // At the very end the last sections may never reach the line: the last one is current.
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4)
        current = headings[headings.length - 1]!.id;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [headings]);
  return active;
}
