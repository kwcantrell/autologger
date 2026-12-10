// Text extraction: raw bytes → readable text cut into sections (what agents read and anchors
// name). Pure (no database, no network).
//
// - HTML: Readability (the Firefox reader view's algorithm) picks the article out of the page
//   chrome; its headings (h1–h6) start sections, numbered by level ("2", "2.1").
// - PDF: unpdf (pdf.js) gives each page's text. Headings come from the PDF's outline (bookmarks)
//   when its titles are found as lines, else from numbered heading lines ("3.2 Method"); without
//   either, each page is a section ("p3").
// - Plain text: one section per paragraph group under a heading-looking line, else one section.

import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { extractOutline, extractText, getDocumentProxy } from 'unpdf';

export interface Section {
  path: string;
  heading: string;
  level: number;
  /** [start, end) in the snapshot's text. */
  start: number;
  end: number;
  page: number | null;
}

export interface Extracted {
  title: string | null;
  text: string;
  sections: Section[];
  licence: string | null;
  extractor: string;
}

export const EXTRACTOR_VERSION = 'documents/1';

const BLOCKS = new Set(
  'p div section article main header footer aside nav ul ol li pre blockquote table thead tbody tfoot tr td th figure figcaption dl dt dd details summary h1 h2 h3 h4 h5 h6 hr form fieldset address'.split(
    ' ',
  ),
);
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'math', 'button']);
const HEADING = /^h([1-6])$/;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Collects blocks of text and headings into text + numbered sections. */
class SectionBuilder {
  text = '';
  sections: Section[] = [];
  private counters: number[] = [];
  private baseLevel: number | null = null;
  private page: number | null = null;
  private readonly title: string | null;

  constructor(title: string | null) {
    this.title = title;
  }

  setPage(page: number): void {
    this.page = page;
  }

  heading(raw: string, level: number, path?: string): void {
    const heading = squash(raw);
    if (!heading) return;
    this.closeLast();
    let p = path;
    if (!p) {
      if (this.baseLevel === null || level < this.baseLevel) this.baseLevel = level;
      const depth = level - this.baseLevel;
      this.counters = this.counters.slice(0, depth + 1);
      while (this.counters.length < depth + 1) this.counters.push(0);
      this.counters[depth] = (this.counters[depth] ?? 0) + 1;
      for (let i = 0; i < depth; i++) if (!this.counters[i]) this.counters[i] = 1;
      p = this.counters.join('.');
    }
    const start = this.text.length;
    this.text += `${heading}\n\n`;
    this.sections.push({ path: p, heading, level, start, end: start, page: this.page });
  }

  block(raw: string, preformatted = false): void {
    const t = preformatted ? raw.replace(/\s+$/, '') : squash(raw);
    if (!t) return;
    if (this.sections.length === 0)
      this.sections.push({
        path: '0',
        heading: this.title ?? '(start)',
        level: 0,
        start: 0,
        end: 0,
        page: this.page,
      });
    this.text += `${t}\n\n`;
  }

  private closeLast(): void {
    const last = this.sections.at(-1);
    if (last) last.end = this.text.length;
  }

  finish(): { text: string; sections: Section[] } {
    this.closeLast();
    // Trim the trailing blank lines (text and section ends).
    const text = this.text.replace(/\s+$/, '');
    const sections = this.sections
      .map((s) => ({ ...s, end: Math.min(s.end, text.length) }))
      .filter((s) => s.end > s.start);
    return { text, sections };
  }
}

// biome-ignore lint/suspicious/noExplicitAny: linkedom's DOM types are loose
type El = any;

function walk(el: El, out: SectionBuilder): void {
  for (const child of el.children ?? []) {
    const tag = String(child.tagName ?? '').toLowerCase();
    if (SKIP.has(tag)) continue;
    const h = HEADING.exec(tag);
    if (h) {
      out.heading(child.textContent ?? '', Number(h[1]));
      continue;
    }
    if (tag === 'pre') {
      out.block(child.textContent ?? '', true);
      continue;
    }
    const hasBlockChild = [...(child.children ?? [])].some((c: El) =>
      BLOCKS.has(String(c.tagName ?? '').toLowerCase()),
    );
    if (hasBlockChild) walk(child, out);
    else out.block(child.textContent ?? '');
  }
}

/** HTML → article text and sections. `url` resolves relative links (licence). */
export function extractHtml(html: string, url: string): Extracted {
  const { document } = parseHTML(html);
  const licenceEl =
    document.querySelector('link[rel~="license"]') ??
    document.querySelector('a[rel~="license"]') ??
    document.querySelector('meta[name="dc.rights" i], meta[name="license" i]');
  const licenceRaw = licenceEl?.getAttribute('href') ?? licenceEl?.getAttribute('content') ?? null;
  let licence: string | null = null;
  if (licenceRaw) {
    try {
      licence = new URL(licenceRaw, url).toString();
    } catch {
      licence = licenceRaw;
    }
  }
  const pageTitle = squash(document.querySelector('title')?.textContent ?? '') || null;
  let article: { title?: string | null; content?: string | null } | null = null;
  try {
    article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], {
      keepClasses: false,
    }).parse();
  } catch {
    article = null;
  }
  const title = squash(article?.title ?? '') || pageTitle;
  const body = article?.content
    ? parseHTML(`<!doctype html><html><body>${article.content}</body></html>`).document.body
    : parseHTML(html).document.body;
  const builder = new SectionBuilder(title);
  walk(body, builder);
  const { text, sections } = builder.finish();
  return { title, text, sections, licence, extractor: `${EXTRACTOR_VERSION}/html-readability` };
}

const NUMBERED_HEADING = /^((?:\d+|[A-Z])(?:\.\d+){0,3})\.?\s+(\p{Lu}[^\n]{1,90})$/u;

/** PDF bytes → text with sections from the outline, numbered headings, or pages. */
export async function extractPdf(bytes: Uint8Array): Promise<Extracted> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text: pages } = await extractText(pdf, { mergePages: false });
  let outlineTitles: string[] = [];
  try {
    const outline = (await extractOutline(pdf)) as unknown as
      | { title: string; items?: unknown[] }[]
      | null;
    const flat = (items: { title: string; items?: unknown[] }[] | undefined): string[] =>
      (items ?? []).flatMap((i) => [
        squash(i.title),
        ...flat(i.items as { title: string; items?: unknown[] }[]),
      ]);
    outlineTitles = flat(outline ?? undefined).filter(Boolean);
  } catch {
    outlineTitles = [];
  }
  let title: string | null = null;
  try {
    const meta = (await pdf.getMetadata()) as { info?: { Title?: string } };
    title = squash(meta.info?.Title ?? '') || null;
  } catch {
    title = null;
  }
  const lines = pages.map((p) => p.split('\n').map(squash));
  const outlineSet = new Set(outlineTitles.map((t) => t.toLowerCase()));
  const isHeading = (line: string): { level: number; path?: string } | null => {
    if (!line || line.length > 100) return null;
    if (outlineSet.size && outlineSet.has(line.toLowerCase())) {
      const m = NUMBERED_HEADING.exec(line);
      return m ? { level: m[1]!.split('.').length, path: m[1] } : { level: 1 };
    }
    if (outlineSet.size) return null;
    const m = NUMBERED_HEADING.exec(line);
    return m ? { level: m[1]!.split('.').length, path: m[1] } : null;
  };
  const headingCount = lines.flat().filter((l) => isHeading(l)).length;
  const builder = new SectionBuilder(title);
  let extractor = `${EXTRACTOR_VERSION}/pdf-pages`;
  if (headingCount >= 2) {
    extractor = `${EXTRACTOR_VERSION}/pdf-${outlineSet.size ? 'outline' : 'numbered'}`;
    const seen = new Set<string>();
    for (const [i, pageLines] of lines.entries()) {
      builder.setPage(i + 1);
      let para: string[] = [];
      const flush = () => {
        builder.block(para.join(' '));
        para = [];
      };
      for (const line of pageLines) {
        const h = isHeading(line);
        if (h && !(h.path && seen.has(h.path))) {
          flush();
          if (h.path) seen.add(h.path);
          builder.heading(line, h.level, h.path);
        } else if (!line) flush();
        else para.push(line);
      }
      flush();
    }
  } else {
    for (const [i, pageLines] of lines.entries()) {
      builder.setPage(i + 1);
      builder.heading(`Page ${i + 1}`, 1, `p${i + 1}`);
      builder.block(pageLines.filter(Boolean).join(' '));
    }
  }
  const { text, sections } = builder.finish();
  return { title, text, sections, licence: null, extractor };
}

/** Plain text → sections under heading-looking lines (markdown "#", or numbered). */
export function extractPlain(body: string): Extracted {
  const builder = new SectionBuilder(null);
  for (const chunk of body.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const first = chunk.trim().split('\n')[0] ?? '';
    const md = /^(#{1,6})\s+(.+)$/.exec(first);
    if (md && !chunk.trim().includes('\n')) builder.heading(md[2]!, md[1]!.length);
    else builder.block(chunk);
  }
  const { text, sections } = builder.finish();
  return { title: null, text, sections, licence: null, extractor: `${EXTRACTOR_VERSION}/text` };
}

/** Extract by content type; null when the type has no extractor. */
export async function extractDocument(
  bytes: Uint8Array,
  contentType: string,
  url: string,
): Promise<Extracted | null> {
  if (contentType === 'application/pdf') return extractPdf(bytes);
  const text = new TextDecoder('utf-8').decode(bytes);
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml')
    return extractHtml(text, url);
  if (contentType === 'text/plain' || contentType === 'text/markdown') return extractPlain(text);
  return null;
}
