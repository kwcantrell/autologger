import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { spaceUi } from './adapter.ts';
import { spaceIdOf } from './shell.tsx';
import { remarkStudyAnchors } from './wikiText.ts';

const render = (md: string) =>
  renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkGfm, remarkStudyAnchors] }, md),
  );

describe('remarkStudyAnchors', () => {
  it('gives headings unique ids', () => {
    const html = render('## Claims\n\ntext\n\n### Évaluation & tests\n\n## Claims\n');
    expect(html).toContain('<h2 id="claims">');
    expect(html).toContain('<h3 id="evaluation-tests">');
    expect(html).toContain('<h2 id="claims-2">');
  });

  it("anchors a claim's list item and moves its fields into a quiet span", () => {
    const html = render(
      '- Overlap helps. {#claim-1} — status: contested; applies: DPR; checked: 2026-12-10; [DPR](https://example.org)\n- Plain item\n',
    );
    expect(html).toContain('<li id="claim-1">');
    expect(html).not.toContain('{#claim-1}');
    expect(html).toContain(
      'Overlap helps.<span data-claim-fields="contested"> — status: contested; applies: DPR; checked: 2026-12-10; </span><a href="https://example.org">DPR</a>',
    );
    expect(html).toContain('<li>Plain item</li>');
  });

  it('leaves list items without an anchor alone', () => {
    const html = render('- Not a claim — status: consensus\n');
    expect(html).toBe('<ul>\n<li>Not a claim — status: consensus</li>\n</ul>');
  });
});

describe('links', () => {
  it('puts a claim fragment into the URL hash', () => {
    const ui = spaceUi('spc_1');
    expect(ui.wikiPageHref?.('wiki_a')).toBe('~/s/spc_1/wiki/wiki_a');
    expect(ui.wikiPageHref?.('wiki_a#claim-3')).toBe('~/s/spc_1/wiki/wiki_a#claim-3');
  });

  it('reads the space id out of a path', () => {
    expect(spaceIdOf('/s/spc_1/wiki/wiki_a')).toBe('spc_1');
    expect(spaceIdOf('/s/spc%201?x=1')).toBe('spc 1');
    expect(spaceIdOf('/tokens')).toBeNull();
  });
});
