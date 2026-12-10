// WikiMarkdown through UiProvider: the variant's links and URLs, and document citations that render
// only for a variant that has documents (AutoLogger's output stays what it was).

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type UiLinkProps, UiProvider } from '../provider';
import { WikiMarkdown } from './WikiMarkdown';

const resolve = (title: string) =>
  title.toLowerCase() === 'pilot' ? { id: 'p 1', title: 'Pilot' } : null;

const BODY = [
  'See [[Pilot]] and [the bit](/sessions/s1?t=60&to=75).',
  '',
  'Spaced: [guide](@doc:d_1#"use small tools" after="first") and tight [t](@doc:d_2#"word").',
].join('\n');

const render = (node: React.ReactNode) => renderToStaticMarkup(node);

function VariantLink({ href, children, ...rest }: UiLinkProps) {
  return (
    <a {...rest} href={href} data-variant-link="">
      {children}
    </a>
  );
}

describe('WikiMarkdown and UiProvider', () => {
  it('without a provider: plain links, default URLs, document citations left as text', () => {
    const html = render(<WikiMarkdown body={BODY} resolve={resolve} />);
    expect(html).toContain('href="/wiki/p%201"');
    expect(html).toContain('data-slot="wiki-citation"');
    expect(html).toContain('href="/sessions/s1?t=60&amp;to=75"');
    expect(html).not.toContain('wiki-doc-citation');
    // The spaced form is not a Markdown link: its text shows as written.
    expect(html).toContain('@doc:d_1#');
    // The tight form parses as a link Markdown can't follow: dim text, as before.
    expect(html).toContain('<span class="text-si-dim">t</span>');
  });

  it('uses the variant link and URLs, and renders document citations as chips', () => {
    const seen: string[] = [];
    const html = render(
      <UiProvider
        adapter={{
          Link: VariantLink,
          wikiPageHref: (id) => `/study/wiki/${id}`,
          docCitationHref: (ref) => {
            seen.push(`${ref.docId}|${ref.exact}|${ref.suffix ?? ''}`);
            return `/docs/${ref.docId}`;
          },
          docTitle: (id) => (id === 'd_1' ? 'Building agents' : null),
        }}
      >
        <WikiMarkdown body={BODY} resolve={resolve} />
      </UiProvider>,
    );
    expect(html).toContain('href="/study/wiki/p 1" data-variant-link=""');
    expect(html.match(/data-slot="wiki-doc-citation"/g)).toHaveLength(2);
    expect(html).toContain('href="/docs/d_1"');
    expect(html).toContain('Building agents');
    expect(html).toContain('Unknown document');
    expect(html).not.toContain('@doc:');
    expect(seen).toEqual(['d_1|use small tools|first', 'd_2|word|']);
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
