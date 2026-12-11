import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXTRACT_LIMITS,
  extractDocument,
  extractHtml,
  extractPdf,
  extractPlain,
} from './extract.ts';
import { parseFeed } from './feeds.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));

describe('extractHtml', () => {
  const r = extractHtml(
    fixture('article.html').toString('utf8'),
    'https://docs.test/engineering/agents',
  );

  it('keeps the article and drops the page chrome', () => {
    expect(r.title).toContain('Building effective agents');
    expect(r.text).toContain('simple, composable patterns');
    expect(r.text).not.toContain('Subscribe to our newsletter');
    expect(r.text).not.toContain('window.track');
    expect(r.licence).toBe('https://docs.test/license');
  });

  it('cuts sections at headings, numbered by level', () => {
    const outline = r.sections.map((s) => [s.path, s.heading]);
    expect(outline).toContainEqual(['1', 'What are agents?']);
    expect(outline).toContainEqual(['1.1', 'When to use agents']);
    expect(outline).toContainEqual(['2', 'Building blocks']);
    expect(outline).toContainEqual(['2.1', 'Prompt chaining']);
    for (const s of r.sections) {
      if (s.level > 0) expect(r.text.slice(s.start, s.end).startsWith(s.heading)).toBe(true);
      expect(s.end).toBeGreaterThan(s.start);
    }
    const when = r.sections.find((s) => s.heading === 'When to use agents')!;
    expect(r.text.slice(when.start, when.end)).toContain('Workflows offer predictability');
  });

  it('dispatches by content type', async () => {
    expect(await extractDocument(new Uint8Array([1, 2]), 'image/png', 'https://x.test')).toBeNull();
    const plain = await extractDocument(
      new TextEncoder().encode('# Title\n\nBody text.'),
      'text/plain',
      'https://x.test',
    );
    expect(plain?.sections.map((s) => s.heading)).toEqual(['Title']);
  });
});

describe('extractPdf', () => {
  it('finds numbered headings with their pages', async () => {
    const r = await extractPdf(fixture('paper.pdf'));
    expect(r.title).toBe('Prompt Injection in Tool-Using Agents');
    expect(r.extractor).toContain('pdf-numbered');
    expect(r.sections.map((s) => [s.path, s.page])).toEqual([
      ['0', 1],
      ['1', 1],
      ['2', 1],
      ['2.1', 2],
      ['3', 2],
    ]);
    const defenses = r.sections.find((s) => s.path === '3')!;
    expect(r.text.slice(defenses.start, defenses.end)).toContain('Require human approval');
  });
});

describe('extractPlain', () => {
  it('uses markdown headings', () => {
    const r = extractPlain('Intro line.\n\n## Setup\n\nInstall it.\n\n## Use\n\nRun it.');
    expect(r.sections.map((s) => s.heading)).toEqual(['(start)', 'Setup', 'Use']);
  });
});

describe('parseFeed', () => {
  it('reads RSS items, resolving relative links', () => {
    const items = parseFeed(fixture('rss.xml').toString('utf8'), 'https://docs.test/feed.xml');
    expect(items.map((i) => i.url)).toEqual([
      'https://docs.test/engineering/writing-tools?utm_source=rss',
      'https://docs.test/engineering/context',
      'https://elsewhere.test/post',
    ]);
    expect(items[1]!.title).toBe('Effective context engineering & you');
    expect(items[0]!.authors).toEqual(['Ada Example']);
    expect(items[0]!.publishedAt?.toISOString()).toBe('2025-12-02T10:00:00.000Z');
  });

  it('reads Atom entries (alternate links, published or updated)', () => {
    const items = parseFeed(fixture('atom.xml').toString('utf8'), 'https://docs.test/atom');
    expect(items.map((i) => [i.url, i.publishedAt?.toISOString()])).toEqual([
      ['https://docs.test/changelog/tool-search', '2025-12-03T09:00:00.000Z'],
      ['https://docs.test/changelog/older', '2025-11-01T09:00:00.000Z'],
    ]);
  });

  it('reads arXiv API answers', () => {
    const [paper] = parseFeed(
      fixture('arxiv.xml').toString('utf8'),
      'https://export.arxiv.org/api',
    );
    expect(paper!.url).toBe('http://arxiv.org/abs/2501.01234v2');
    expect(paper!.title).toBe('Defending Tool-Using Agents Against Indirect Prompt Injection');
    expect(paper!.authors).toEqual(['Grace Researcher', 'Alan Coauthor']);
  });

  it('ignores non-feeds and non-http links', () => {
    expect(parseFeed('<html><body>no</body></html>', 'https://x.test')).toEqual([]);
    expect(
      parseFeed(
        '<rss><channel><item><link>javascript:alert(1)</link></item></channel></rss>',
        'https://x.test',
      ),
    ).toEqual([]);
  });
});

describe('long sections', () => {
  it('keep the heading trail', () => {
    const r = extractHtml(
      fixture('article.html').toString('utf8'),
      'https://docs.test/engineering/agents',
    );
    expect(r.sections.find((s) => s.path === '2.1')!.trail).toEqual([
      'Building blocks',
      'Prompt chaining',
    ]);
  });

  it('split at paragraph, then sentence boundaries, keeping heading and trail', () => {
    const para = (n: number) =>
      Array.from({ length: 12 }, (_, i) => `Paragraph ${n} sentence ${i} says something.`).join(
        ' ',
      );
    const html = `<html><head><title>Big page</title></head><body><article><h2>Guide</h2><h3>Long part</h3>${Array.from(
      { length: 12 },
      (_, n) => `<p>${para(n)}</p>`,
    ).join('')}<h3>Short</h3><p>Tiny.</p></article></body></html>`;
    const r = extractHtml(html, 'https://docs.test/big');
    const parts = r.sections.filter((s) => s.path.startsWith('1.1'));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((s) => s.path)).toEqual(parts.map((_, i) => (i ? `1.1~${i + 1}` : '1.1')));
    for (const [i, s] of parts.entries()) {
      expect(s.end - s.start).toBeLessThanOrEqual(3000);
      expect(s.heading).toBe('Long part');
      expect(s.trail).toEqual(['Guide', 'Long part']);
      // Contiguous ranges; each later part starts at a paragraph.
      if (i) expect(s.start).toBe(parts[i - 1]!.end);
      if (i) expect(r.text.slice(s.start, s.start + 9)).toBe('Paragraph');
    }
    expect(r.sections.at(-1)).toMatchObject({ path: '1.2', heading: 'Short' });

    // A wall of text with no paragraphs is cut at a sentence end.
    const wall = extractPlain(para(1).repeat(10));
    expect(wall.sections.length).toBeGreaterThan(1);
    expect(wall.text.slice(wall.sections[0]!.end - 2, wall.sections[0]!.end)).toBe('. ');
  });

  it('cut CJK text at full stops, never inside a surrogate pair, and count sections before splitting', () => {
    const cjk = extractPlain('これは文です。'.repeat(1000));
    expect(cjk.sections.length).toBeGreaterThan(1);
    expect(cjk.text.slice(cjk.sections[0]!.end - 1, cjk.sections[0]!.end)).toBe('。');
    const emoji = extractPlain(`x${'😀'.repeat(4000)}`);
    for (const sec of emoji.sections) {
      const first = emoji.text.charCodeAt(sec.start);
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
    }
    // One long section split into many parts is still one section for maxSections.
    const one = extractPlain(`# Only\n\n${'Words here. '.repeat(2000)}`, {
      ...DEFAULT_EXTRACT_LIMITS,
      maxSections: 1,
    });
    expect(one.sections.length).toBeGreaterThan(1);
  });
});
