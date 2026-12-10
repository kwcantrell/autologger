// Feed parsing: RSS 2.0, Atom (including the arXiv API, which answers in Atom) and RSS 1.0/RDF.
// Pure: XML text in, items out. Entities are left unexpanded beyond the XML built-ins (no DTDs).

import { XMLParser } from 'fast-xml-parser';

export interface FeedItem {
  url: string;
  title: string | null;
  publishedAt: Date | null;
  authors: string[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  processEntities: true,
  htmlEntities: false,
  removeNSPrefix: true,
  isArray: (name) => ['item', 'entry', 'link', 'author', 'category'].includes(name),
});

// biome-ignore lint/suspicious/noExplicitAny: parsed XML is untyped
type Node = any;

const textOf = (v: Node): string | null => {
  if (v == null) return null;
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim() || null;
  if (typeof v === 'object' && '#text' in v) return String(v['#text']).trim() || null;
  return null;
};

const dateOf = (v: Node): Date | null => {
  const s = textOf(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

function absolute(href: string | null, base: string): string | null {
  if (!href) return null;
  try {
    const u = new URL(href, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Items of an RSS/Atom/RDF feed, newest first as the feed lists them. `base` resolves links. */
export function parseFeed(xml: string, base: string): FeedItem[] {
  const doc = parser.parse(xml) as Node;
  const out: FeedItem[] = [];
  if (doc?.rss?.channel) {
    for (const item of doc.rss.channel.item ?? []) {
      const url = absolute(textOf(item.link?.[0]) ?? textOf(item.guid), base);
      if (!url) continue;
      out.push({
        url,
        title: textOf(item.title),
        publishedAt: dateOf(item.pubDate ?? item.date),
        authors: [textOf(item.creator) ?? textOf(item.author?.[0])].filter((a): a is string => !!a),
      });
    }
  } else if (doc?.feed) {
    for (const entry of doc.feed.entry ?? []) {
      const links: Node[] = entry.link ?? [];
      const alt =
        links.find((l) => !l['@rel'] || l['@rel'] === 'alternate') ??
        links.find((l) => l['@type'] === 'text/html') ??
        links[0];
      const url = absolute(alt?.['@href'] ?? textOf(entry.id), base);
      if (!url) continue;
      out.push({
        url,
        title: textOf(entry.title)?.replace(/\s+/g, ' ') ?? null,
        publishedAt: dateOf(entry.published ?? entry.updated),
        authors: (entry.author ?? [])
          .map((a: Node) => textOf(a?.name))
          .filter((a: string | null): a is string => !!a),
      });
    }
  } else if (doc?.RDF) {
    for (const item of doc.RDF.item ?? []) {
      const url = absolute(textOf(item.link?.[0]) ?? item['@about'] ?? null, base);
      if (!url) continue;
      out.push({ url, title: textOf(item.title), publishedAt: dateOf(item.date), authors: [] });
    }
  }
  return out;
}
