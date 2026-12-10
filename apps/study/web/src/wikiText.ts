// What the Study screens read out of a page body without another op: its claims and their
// status, its document citations, the pages it links to and its topic hub. Built on the knowledge
// module's own parsers (the ones wiki.lint uses), so the counts match the server's.

import {
  docCitations,
  normTitle,
  parseClaims,
  WIKI_LINK,
  wikiLinkTargets,
  withoutFragment,
} from '@autologger/knowledge/contract';
import type { WikiResolver } from '@autologger/ui/wiki';

export interface PageFacts {
  claims: number;
  /** Claims per status (consensus, contested, superseded; other text as written). */
  claimStatus: Record<string, number>;
  /** Document citations, repeats counted. */
  citations: number;
  /** Distinct cited documents, in order of first citation. */
  docIds: string[];
  /** Distinct `[[link]]` targets without their `#claim-N` fragment, in order. */
  links: string[];
  /** The `**Hub:**` line's first link, as written. */
  hub: string | null;
}

const HUB_LINE = /^\s*\*\*Hubs?:\*\*(.*)$/im;

export function pageFacts(bodyMd: string): PageFacts {
  const claims = parseClaims(bodyMd);
  const claimStatus: Record<string, number> = {};
  for (const c of claims) if (c.status) claimStatus[c.status] = (claimStatus[c.status] ?? 0) + 1;
  const cites = docCitations(bodyMd);
  const links = new Map<string, string>();
  for (const t of wikiLinkTargets(bodyMd)) {
    const target = withoutFragment(t);
    if (!links.has(normTitle(target))) links.set(normTitle(target), target);
  }
  const hubLine = HUB_LINE.exec(bodyMd)?.[1] ?? '';
  WIKI_LINK.lastIndex = 0;
  const hub = WIKI_LINK.exec(hubLine)?.[1]?.trim() ?? null;
  WIKI_LINK.lastIndex = 0;
  return {
    claims: claims.length,
    claimStatus,
    citations: cites.length,
    docIds: [...new Set(cites.map((c) => c.docId))],
    links: [...links.values()],
    hub: hub ? withoutFragment(hub) : null,
  };
}

const CLAIM_LINK = /\[\[([^[\]|\n]+?)#claim-(\d+)\s*\]\]/g;

/**
 * Claim links `[[Page#claim-12]]` read as "Page, claim 12" (or "claim 12" on the page itself),
 * and the `{#claim-N}` anchors are left for `claimAnchors` to turn into ids.
 */
export function readableClaimLinks(bodyMd: string, ownTitle: string): string {
  return bodyMd.replace(CLAIM_LINK, (_m, target: string, n: string) => {
    const page = target.trim();
    const label = normTitle(page) === normTitle(ownTitle) ? `claim ${n}` : `${page}, claim ${n}`;
    return `[[${page}#claim-${n}|${label}]]`;
  });
}

/**
 * The space's resolver, also resolving `Page#fragment` to the page with the fragment kept on the
 * id (`wiki_…#claim-12`): Study's `wikiPageHref` puts it after the URL as the `#hash`.
 */
export function withFragments(resolve: WikiResolver): WikiResolver {
  return (title) => {
    const page = resolve(title);
    if (page) return page;
    const hash = title.lastIndexOf('#');
    if (hash <= 0) return null;
    const base = resolve(withoutFragment(title));
    const fragment = title.slice(hash + 1).trim();
    return base && fragment ? { ...base, id: `${base.id}#${fragment}` } : base;
  };
}

/** `{#claim-N}` written after a claim: the anchor its list item gets. */
export const CLAIM_ANCHOR = /\s*\{#(claim-\d+)\}/;

/** A heading's id: lowercase words joined by dashes, unique within `taken`. */
export function slug(text: string, taken: Set<string>): string {
  const base =
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'section';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** Where a claim's fields start: " — status:" (an em or en dash, or one or two hyphens). */
export const CLAIM_FIELDS = /\s(?:—|–|--?)\s*status\s*:/i;

/** The slice of the Markdown syntax tree (mdast) the anchors plugin reads and writes. */
interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, string> };
}

const textOf = (n: MdNode): string =>
  n.type === 'text' || n.type === 'inlineCode'
    ? (n.value ?? '')
    : (n.children ?? []).map(textOf).join('');

function setProp(n: MdNode, key: string, value: string): void {
  n.data = { ...n.data, hProperties: { ...n.data?.hProperties, [key]: value } };
}

/** Text nodes inside `n`, depth first, with the array that holds each (to split it in place). */
function* textNodes(n: MdNode): Generator<[MdNode, MdNode[], number]> {
  const kids = n.children ?? [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i]!;
    if (k.type === 'text') yield [k, kids, i];
    else if (k.type !== 'listItem') yield* textNodes(k); // a nested list item is its own claim
  }
}

function claimItem(li: MdNode): void {
  let anchor: string | null = null;
  for (const [t] of textNodes(li)) {
    const m = CLAIM_ANCHOR.exec(t.value ?? '');
    if (m) {
      anchor = m[1]!;
      t.value = t.value!.replace(CLAIM_ANCHOR, '');
      break;
    }
  }
  if (!anchor) return;
  setProp(li, 'id', anchor);
  // The claim's fields ("— status: …; applies: …; checked: …;") go into a quieter span.
  for (const [t, siblings, i] of textNodes(li)) {
    const at = (t.value ?? '').search(CLAIM_FIELDS);
    if (at < 0) continue;
    const tail = t.value!.slice(at);
    const status = /status\s*:\s*(\w+)/i.exec(tail)?.[1]?.toLowerCase() ?? '';
    t.value = t.value!.slice(0, at);
    siblings.splice(i + 1, 0, {
      type: 'claimFields',
      children: [{ type: 'text', value: tail }],
      data: { hName: 'span', hProperties: { 'data-claim-fields': status } },
    });
    return;
  }
}

/**
 * A remark plugin for Study's wiki page: h2/h3 headings get ids (for the contents list and
 * `#links`), each claim's list item gets its `{#claim-N}` anchor as id (the marker leaves the
 * text), and the claim's fields move into a `data-claim-fields` span. All on the syntax tree, so
 * React renders the result and nothing edits its DOM afterwards.
 */
export function remarkStudyAnchors() {
  return (tree: MdNode) => {
    const taken = new Set<string>();
    const visit = (n: MdNode) => {
      if (n.type === 'heading' && (n.depth === 2 || n.depth === 3))
        setProp(n, 'id', slug(textOf(n).trim(), taken));
      if (n.type === 'listItem') claimItem(n);
      for (const k of n.children ?? []) visit(k);
    };
    visit(tree);
  };
}
