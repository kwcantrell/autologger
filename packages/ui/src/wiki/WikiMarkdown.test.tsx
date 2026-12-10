// The wiki views through UiProvider: every link and URL goes through the variant's adapter,
// document citations render only for a variant that has documents, and nested providers and
// partial adapters fall back as documented. (Tooltip content is rendered inline here.)

import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { type UiAdapter, type UiLinkProps, UiProvider, useUi } from '../provider';
import { WikiMarkdown } from './WikiMarkdown';
import { BacklinksSection, WikiPageHeader } from './WikiPageParts';

vi.mock('../patterns/Tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => (
    <span data-tip="">
      <span data-tip-content="">{content}</span>
      {children}
    </span>
  ),
}));

const resolve = (title: string) =>
  title.toLowerCase() === 'pilot' ? { id: 'p 1', title: 'Pilot' } : null;

const BODY = [
  'See [[Pilot]], [the page](/wiki/p1), [the session](/sessions/s9) and [the bit](/sessions/s1?t=60&to=75).',
  '',
  'Spaced: [guide](@doc:d_1#"use small tools" after="first") and tight [t](@doc:d_2#"word").',
].join('\n');

const render = (node: ReactNode) => renderToStaticMarkup(node);

function VariantLink({ href, children, ...rest }: UiLinkProps) {
  return (
    <a {...rest} href={href} data-variant-link="">
      {children}
    </a>
  );
}

const study: Partial<UiAdapter> = {
  Link: VariantLink,
  wikiPageHref: (id) => `/study/wiki/${id}`,
  sessionHref: (id) => `/study/lectures/${id}`,
  sourceCitationHref: (r) => `/study/lectures/${r.sessionId}#${r.startSec}-${r.endSec ?? ''}`,
  docCitationHref: (ref) => `/docs/${ref.docId}`,
  kindLabel: (k) => (k === 'concept' ? 'Concept' : k.toUpperCase()),
};

describe('WikiMarkdown and UiProvider', () => {
  it('without a provider: plain links, AutoLogger URLs, document citations left as text', () => {
    const html = render(<WikiMarkdown body={BODY} resolve={resolve} />);
    expect(html).toContain('href="/wiki/p%201"');
    expect(html).toContain('href="/wiki/p1"');
    expect(html).toContain('href="/sessions/s9"');
    expect(html).toContain('data-slot="wiki-citation"');
    expect(html).toContain('href="/sessions/s1?t=60&amp;to=75"');
    expect(html).not.toContain('wiki-doc-citation');
    // The spaced form is not a Markdown link: its text shows as written.
    expect(html).toContain('@doc:d_1#');
    // The tight form parses as a link Markdown can't follow: dim text, as before.
    expect(html).toContain('<span class="text-si-dim">t</span>');
  });

  it('builds every in-app URL through the adapter', () => {
    const html = render(
      <UiProvider adapter={study}>
        <WikiMarkdown body={BODY} resolve={resolve} />
      </UiProvider>,
    );
    expect(html).toContain('href="/study/wiki/p 1" data-variant-link=""');
    expect(html).toContain('href="/study/wiki/p1" data-variant-link=""');
    expect(html).toContain('href="/study/lectures/s9" data-variant-link=""');
    expect(html).toContain('href="/study/lectures/s1#60-75"');
    expect(html).not.toContain('href="/sessions/');
    expect(html).not.toContain('href="/wiki/');
  });

  it('builds short citations through sourceCitationHref', () => {
    const html = render(
      <UiProvider adapter={study}>
        <WikiMarkdown body="Cited [x](@12-30) and [@s2:5]." resolve={resolve} sessionId="s7" />
      </UiProvider>,
    );
    expect(html).toContain('href="/study/lectures/s7#12-30"');
    expect(html).toContain('href="/study/lectures/s2#5-"');
  });

  it('renders recording citations as plain chips when sourceCitationHref returns null', () => {
    const html = render(
      <UiProvider adapter={{ ...study, sourceCitationHref: () => null }}>
        <WikiMarkdown body="Cited [x](@s2:12-30)." resolve={resolve} />
      </UiProvider>,
    );
    expect(html).toContain('<span data-slot="wiki-citation"');
    expect(html).not.toContain('/study/lectures/s2');
  });

  it('renders document citations as chips, titled by the docTitle prop', () => {
    const html = render(
      <UiProvider adapter={study}>
        <WikiMarkdown
          body={BODY}
          resolve={resolve}
          docTitle={(id) => (id === 'd_1' ? 'Building agents' : null)}
        />
      </UiProvider>,
    );
    expect(html.match(/data-slot="wiki-doc-citation"/g)).toHaveLength(2);
    expect(html).toContain('href="/docs/d_1"');
    expect(html).toContain('Building agents');
    expect(html).toContain('Unknown document');
    expect(html).not.toContain('@doc:');
    // The quote is part of the accessible name, not just the tooltip.
    expect(html).toContain('<span class="sr-only">: “use small tools”</span>');
  });

  it('names a document "Document" while its title is unknown, and shows the quote when unlabelled', () => {
    const html = render(
      <UiProvider adapter={study}>
        <WikiMarkdown body={'[](@doc:d_3#"just the quote")'} resolve={resolve} />
      </UiProvider>,
    );
    expect(html).toContain('>Document</span>');
    expect(html).toContain('<span data-tip-content="">“just the quote”</span>');
  });

  it('leaves document citations inside code alone', () => {
    const html = render(
      <UiProvider adapter={{ docCitationHref: () => '/x' }}>
        <WikiMarkdown body={'`[a](@doc:d_1#"q r")`'} resolve={resolve} />
      </UiProvider>,
    );
    expect(html).not.toContain('wiki-doc-citation');
    expect(html).toContain('<code>');
  });
});

describe('page parts through the adapter', () => {
  const page = {
    kind: 'concept',
    title: 'Retries',
    aliases: [],
    updatedBy: { id: 'u1', name: 'Kim' },
    updatedAt: '2026-12-10T10:00:00Z',
    revision: 3,
    sessionId: 'lec_1',
  } as unknown as Parameters<typeof WikiPageHeader>[0]['page'];

  it('links "Open session" with sessionHref and labels kinds with kindLabel', () => {
    const html = render(
      <UiProvider adapter={study}>
        <WikiPageHeader page={page} />
      </UiProvider>,
    );
    expect(html).toContain('href="/study/lectures/lec_1"');
    expect(html).toContain('>Concept</span>');
  });

  it('links backlinks with wikiPageHref, with a unique heading id', () => {
    const html = render(
      <UiProvider adapter={study}>
        <BacklinksSection backlinks={[{ id: 'w2', title: 'Timeouts', kind: 'person' }]} />
        <BacklinksSection backlinks={[]} />
      </UiProvider>,
    );
    expect(html).toContain('href="/study/wiki/w2"');
    expect(html).toContain('PERSON');
    const ids = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(html).not.toContain('id="wiki-backlinks"');
  });
});

function Probe() {
  const ui = useUi();
  return (
    <span>
      {ui.wikiPageHref('a')}|{ui.sessionHref('b')}|{ui.kindLabel('bit')}|
      {ui.docCitationHref ? 'docs' : 'nodocs'}
    </span>
  );
}

describe('UiProvider merging', () => {
  it('fills a partial adapter from the defaults', () => {
    const html = render(
      <UiProvider adapter={{ wikiPageHref: (id) => `/w/${id}` }}>
        <Probe />
      </UiProvider>,
    );
    expect(html).toContain('/w/a|/sessions/b|bit|');
    expect(html).toContain('nodocs');
  });

  it('a nested provider overrides only what it names, keeping the parent adapter', () => {
    const html = render(
      <UiProvider adapter={study}>
        <UiProvider adapter={{ sessionHref: (id) => `/inner/${id}` }}>
          <Probe />
        </UiProvider>
      </UiProvider>,
    );
    expect(html).toContain('/study/wiki/a|/inner/b|BIT|');
    expect(html).toContain('docs');
  });
});
