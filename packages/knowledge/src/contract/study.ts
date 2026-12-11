// Study extensions of the wiki, as pure parsing (web-safe): document citations, claims, and the
// app-side checks of skill and agent pages. They are used only when the variant turns them on
// (configureKnowledge `extensions`); AutoLogger leaves them off, and none of these forms parses
// as an AutoLogger citation.

import { parseHeading } from './knowledge.ts';
import { maskCode, normTitle, WIKI_LINK, wikiCitations } from './wikiLinks.ts';

// ── Document citations ───────────────────────────────────────────────────

/**
 * A citation of a passage of a document: `[label](@doc:<docId>#"exact quote")`, optionally with
 * the words around it to tell repeats apart: `[label](@doc:<docId>#"exact" before="…" after="…")`.
 * The quote is a W3C TextQuoteSelector's `exact` (before/after its `prefix`/`suffix`).
 */
export interface DocCitation {
  docId: string;
  exact: string;
  prefix?: string;
  suffix?: string;
  label: string;
  /** Offsets of the whole link in the body. */
  start: number;
  end: number;
}

const DOC_CITATION =
  /\[((?:\\.|[^\\[\]\n])*)\]\(\s*@doc:([A-Za-z0-9_-]{1,64})#"([^"\n]+)"((?:\s+(?:before|after)="[^"\n]*")*)\s*\)/g;
const CONTEXT = /(before|after)="([^"\n]*)"/g;

/** The document citations of a body, in order (repeats kept; links inside code ignored). */
export function docCitations(bodyMd: string): DocCitation[] {
  const out: DocCitation[] = [];
  for (const m of maskCode(bodyMd).matchAll(DOC_CITATION)) {
    const c: DocCitation = {
      docId: m[2]!,
      exact: m[3]!.trim(),
      label: (m[1] ?? '').replace(/\\(.)/g, '$1').trim(),
      start: m.index!,
      end: m.index! + m[0].length,
    };
    for (const [, key, value] of (m[4] ?? '').matchAll(CONTEXT)) {
      if (!value) continue;
      if (key === 'before') c.prefix = value;
      else c.suffix = value;
    }
    out.push(c);
  }
  return out;
}

/** Words in a quote (for the copyright limit). */
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
/** Sentences in a quote: ends of sentences followed by more text, plus one. */
export const sentenceCount = (text: string) =>
  (text.trim().match(/[.!?…]["”’)\]]*\s+(?=\S)/g)?.length ?? 0) + 1;

/** A quote longer than export allows: over 50 words or over 2 sentences. */
export const QUOTE_MAX_WORDS = 50;
export const QUOTE_MAX_SENTENCES = 2;
export const quoteTooLong = (text: string) =>
  wordCount(text) > QUOTE_MAX_WORDS || sentenceCount(text) > QUOTE_MAX_SENTENCES;

/**
 * Verbatim passages of a body over the quote limit: document citation quotes, `>` blockquote
 * runs and text in double quotes (straight or curly). Excerpts, at most 5.
 */
export function longQuotes(bodyMd: string): string[] {
  const out: string[] = [];
  const masked = maskCode(bodyMd);
  for (const c of docCitations(bodyMd)) if (quoteTooLong(c.exact)) out.push(c.exact);
  let run: string[] = [];
  const flush = () => {
    const text = run.join(' ').trim();
    if (text && quoteTooLong(text)) out.push(text);
    run = [];
  };
  for (const line of masked.split('\n')) {
    const q = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (q) run.push(q[1]!);
    else flush();
  }
  flush();
  const prose = masked.replace(DOC_CITATION, ' ');
  for (const m of prose.matchAll(/["“]([^"“”\n]{40,})["”]/g))
    if (quoteTooLong(m[1]!)) out.push(m[1]!);
  return [...new Set(out)].slice(0, 5).map((q) => (q.length > 160 ? `${q.slice(0, 157)}…` : q));
}

// ── Export licenses ──────────────────────────────────────────────────────

/** The SPDX licenses an export can carry (LICENSE text: src/licenses.ts). */
export const EXPORT_LICENSES = ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', 'CC-BY-4.0'] as const;
export type ExportLicense = (typeof EXPORT_LICENSES)[number];
export const isExportLicense = (v: string): v is ExportLicense =>
  (EXPORT_LICENSES as readonly string[]).includes(v);

// ── Claims ───────────────────────────────────────────────────────────────

export const CLAIM_STATUSES = ['consensus', 'contested', 'superseded'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/**
 * One item of a page's `## Claims` section:
 * `- <claim> — status: consensus|contested|superseded; applies: <versions>; checked: <YYYY-MM-DD>;
 * tags: cost, latency; [cite](@doc:…) …` with an optional `{#claim-N}` anchor; without one the
 * anchor is `claim-<position>`.
 */
export interface ParsedClaim {
  anchor: string;
  ord: number;
  text: string;
  status: string;
  applies: string;
  checked: string;
  tags: string[];
  docIds: string[];
  sourceCites: number;
  /** Citations on the item, repeats counted (document and source citations). */
  citations: number;
  /**
   * What is wrong with the item as written (missing status, bad date, no citation, more than
   * MAX_CLAIM_CITATIONS citations, superseded without a `superseded by [[Page#claim-M]]` link…).
   */
  problems: string[];
}

/** More citations than this on one claim is reported (lint only): cite the strongest. */
export const MAX_CLAIM_CITATIONS = 3;
const SUPERSEDED_BY = /superseded by\s+\[\[[^[\]\n]+#claim-\d+\s*(?:\|[^[\]\n]*)?\]\]/i;

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const ANCHOR = /\{#(claim-\d+)\}/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Where a claim's fields start: the first ` — status:` (an em or en dash, `-` or `--`, with
 * whitespace before it). Linear: a dash literal anchors each try.
 */
function findMeta(line: string): { index: number; length: number } | null {
  const re = /(?:—|–|--?)[ \t]*status[ \t]*:/gi;
  for (let m = re.exec(line); m; m = re.exec(line))
    if (m.index > 0 && /\s/.test(line[m.index - 1]!)) {
      let i = m.index;
      while (i > 0 && /\s/.test(line[i - 1]!)) i--;
      return { index: i, length: m.index + m[0].length - i };
    }
  return null;
}

/** The lines under a `## <name>` section (up to the next `#`/`##` heading), code kept out. */
export function sectionLines(bodyMd: string, name: string): string[] {
  const want = name.toLowerCase();
  const out: string[] = [];
  let inSection = false;
  let fence: string | null = null;
  for (const line of bodyMd.split('\n')) {
    const f = FENCE.exec(line);
    if (f) {
      fence = fence ? (line.trimStart().startsWith(fence) ? null : fence) : f[1]!;
      continue;
    }
    if (fence) continue;
    const h = parseHeading(line);
    if (h && h[1].length <= 2) {
      inSection = h[1] === '##' && h[2].trim().toLowerCase() === want;
      continue;
    }
    if (inSection) out.push(line);
  }
  return out;
}

/** List items of lines (continuation lines joined to their item). */
function listItems(lines: string[]): string[] {
  const items: string[] = [];
  for (const line of lines) {
    const item = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    if (item) items.push(item[1]!);
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items;
}

const stripCitations = (s: string) =>
  s
    .replace(/\[((?:\\.|[^\\[\]\n])*)\]\(\s*@[^)\n]*\)/g, ' ')
    .replace(/\[((?:\\.|[^\\[\]\n])*)\]\(\s*\/sessions\/[^)\n]*\)/g, ' ')
    .replace(/\[@[^\s[\]\\]+\]/g, ' ');

/**
 * The raw Markdown of each `## Claims` item (continuation lines kept), with its anchor numbered
 * as parseClaims numbers it.
 */
export function claimItems(bodyMd: string): { anchor: string; markdown: string }[] {
  const items: string[] = [];
  for (const line of sectionLines(bodyMd, 'Claims')) {
    if (/^\s{0,3}[-*+]\s+/.test(line)) items.push(line);
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += `\n${line}`;
  }
  return items.map((raw, i) => ({
    anchor: ANCHOR.exec(raw)?.[1] ?? `claim-${i + 1}`,
    markdown: raw,
  }));
}

/** The claims of a page body (empty when it has no `## Claims` section). */
export function parseClaims(bodyMd: string, pageSessionId?: string | null): ParsedClaim[] {
  const out: ParsedClaim[] = [];
  const items = listItems(sectionLines(bodyMd, 'Claims'));
  items.forEach((raw, i) => {
    const problems: string[] = [];
    const anchor = ANCHOR.exec(raw)?.[1] ?? `claim-${i + 1}`;
    const line = raw.replace(ANCHOR, ' ');
    const meta = findMeta(line);
    const text = (meta ? line.slice(0, meta.index) : stripCitations(line))
      .replace(/\s+/g, ' ')
      .trim();
    const fields = new Map<string, string>();
    if (meta) {
      const rest = `status:${stripCitations(line.slice(meta.index + meta.length))}`;
      for (const part of rest.split(';')) {
        const p = part.trim();
        const kv = /^([a-z]+)[ \t]*:/i.exec(p);
        if (kv) fields.set(kv[1]!.toLowerCase(), p.slice(kv[0].length).trim());
      }
    } else problems.push('no "— status: …" after the claim');
    const status = (fields.get('status') ?? '').toLowerCase();
    if (meta && !(CLAIM_STATUSES as readonly string[]).includes(status))
      problems.push(`status must be ${CLAIM_STATUSES.join(', ')}`);
    const checked = fields.get('checked') ?? '';
    if (meta && !ISO_DATE.test(checked)) problems.push('checked must be a date, YYYY-MM-DD');
    const docCites = docCitations(raw);
    const docIds = [...new Set(docCites.map((c) => c.docId))];
    const sourceCites = wikiCitations(raw, pageSessionId).length;
    const citations = docCites.length + sourceCites;
    if (!docIds.length && !sourceCites) problems.push('no citation');
    if (citations > MAX_CLAIM_CITATIONS)
      problems.push(
        `${citations} citations: keep the ${MAX_CLAIM_CITATIONS} strongest (more make the claim hard to check)`,
      );
    if (status === 'superseded' && !SUPERSEDED_BY.test(line))
      problems.push('superseded with no "superseded by [[Page#claim-M]]" link to what replaced it');
    out.push({
      anchor,
      ord: i + 1,
      text,
      status,
      applies: fields.get('applies') ?? '',
      checked,
      tags: (fields.get('tags') ?? '')
        .split(/[,\s]+/)
        .map((t) => t.toLowerCase())
        .filter(Boolean),
      docIds,
      sourceCites,
      citations,
      problems,
    });
  });
  const seen = new Set<string>();
  for (const c of out) {
    if (seen.has(c.anchor)) c.problems.push(`duplicate anchor ${c.anchor}`);
    seen.add(c.anchor);
  }
  return out;
}

/** A `[[Page#claim-N]]` link: the page as written and the claim anchor. */
export interface ClaimRef {
  target: string;
  anchor: string;
}

/** The claim links of some text, in order. */
export function claimRefs(text: string): ClaimRef[] {
  const out: ClaimRef[] = [];
  for (const m of text.matchAll(WIKI_LINK)) {
    const parts = /^(.*?)#(claim-\d+)\s*$/.exec(m[1] ?? '');
    if (parts?.[1]?.trim()) out.push({ target: parts[1].trim(), anchor: parts[2]! });
  }
  return out;
}

/** A link target without its `#fragment` (`Page#claim-3` → `Page`). */
export const withoutFragment = (target: string) => target.replace(/#[^#]*$/, '').trim() || target;

/** The parent theme a sub-theme names on its `**Parent:** [[…]]` line, trimmed; null without one. */
export function themeParentTitle(bodyMd: string): string | null {
  return /^\*\*Parent:\*\*\s*\[\[([^[\]|#\n]+)/m.exec(bodyMd)?.[1]?.trim() ?? null;
}

/**
 * The pages a theme page covers: the distinct link targets under its `## Pages` section, as
 * written (a `#fragment` dropped), in order.
 */
export function themePageTargets(bodyMd: string): string[] {
  const seen = new Map<string, string>();
  for (const m of sectionLines(bodyMd, 'Pages').join('\n').matchAll(WIKI_LINK)) {
    const t = withoutFragment((m[1] ?? '').trim());
    if (t && !seen.has(normTitle(t))) seen.set(normTitle(t), t);
  }
  return [...seen.values()];
}

// ── Skill and agent pages ───────────────────────────────────────────────

/** The fixed sections of skill and agent pages (the only `##` sections allowed). */
export const SKILL_SECTIONS = ['Instructions', 'Evals', 'Security review', 'Versions', 'Notes'];
/** Sections whose lines need no claim link (everything else exported does). */
const UNTRACED_SECTIONS = new Set(['evals', 'security review', 'versions', 'notes']);

/** Where the frontmatter block ends (0 when there is none). */
function frontmatterEnd(bodyMd: string): number {
  if (!bodyMd.startsWith('---\n')) return 0;
  const close = bodyMd.indexOf('\n---', 3);
  if (close < 0) return 0;
  const after = close + 4;
  if (after < bodyMd.length && bodyMd[after] !== '\n') return 0;
  return Math.min(after + 1, bodyMd.length);
}

/**
 * Frontmatter `key: value` fields, keys lower-cased: a scalar value is one item as written; YAML
 * `- item` lines under a key are its items. Null without a frontmatter block.
 */
export function frontmatter(bodyMd: string): Map<string, string[]> | null {
  const body = bodyMd.replace(/^﻿/, '');
  const end = frontmatterEnd(body);
  if (!end) return null;
  const out = new Map<string, string[]>();
  let key: string | null = null;
  for (const line of body.slice(4, end).split('\n')) {
    if (line.startsWith('---')) break;
    const colon = line.indexOf(':');
    if (colon > 0 && /^[A-Za-z][\w-]*$/.test(line.slice(0, colon).trimEnd())) {
      key = line.slice(0, colon).trimEnd().toLowerCase();
      const value = line.slice(colon + 1).trim();
      out.set(key, value ? [value] : []);
      continue;
    }
    const t = line.trim();
    if (key && /^\s/.test(line) && t.startsWith('- ')) out.get(key)!.push(t.slice(2).trim());
  }
  return out;
}

const unquote = (s: string) => s.trim().replace(/^["']/, '').replace(/["']$/, '');

/**
 * A tool list as Claude Code reads it: comma- and/or whitespace-separated, a `[…]` YAML flow list
 * too, keeping parenthesised arguments together (`Bash(git status:*)`, `Bash(npm run test)`).
 */
export function splitTools(values: string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    let s = raw.trim();
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    let depth = 0;
    let cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
        if (unquote(cur)) out.push(unquote(cur));
        cur = '';
      } else cur += ch;
    }
    if (unquote(cur)) out.push(unquote(cur));
  }
  return out;
}

/** Tools that write files or run commands, or a wildcard: they need a justification. */
export function riskyTool(tool: string): boolean {
  const open = tool.indexOf('(');
  const name = (open >= 0 ? tool.slice(0, open) : tool).trim();
  const pattern = open >= 0 && tool.endsWith(')') ? tool.slice(open + 1, -1).trim() : undefined;
  // A wildcard tool name (`*`, `mcp__*`) or a pattern that allows everything (`Bash(*)`).
  if (name.includes('*') || pattern === '*' || pattern === ':*' || pattern === '') return true;
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) return true;
  // Bash without a command pattern runs anything; `Bash(npm test:*)` is narrow.
  return name === 'Bash' && pattern === undefined;
}

/**
 * Frontmatter keys that only name or describe; any other key (hooks, mcpServers, permissionMode,
 * …) can widen what a skill or agent does and needs a justification.
 */
const PLAIN_KEYS = new Set([
  'name',
  'description',
  'allowed-tools',
  'tools',
  'disallowed-tools',
  'disallowedtools',
  'model',
  'color',
  'version',
  'license',
  'argument-hint',
  'when_to_use',
]);

/** What a skill page's checks know about a claim it cites (null: no such page or claim). */
export interface CitedClaim {
  status: string;
  tags: string[];
  /** Under-sourced as wiki.lint counts it (no primary/reputable source, fewer than two community). */
  weak?: boolean;
}

/** The evidence rule of a claim, over the trust tiers of its cited documents (null: no evidence). */
export function claimSupport(
  docTrust: (string | null | undefined)[],
  sourceCites: number,
): { trusted: number; community: number; weak: boolean } {
  const trusted = docTrust.filter((t) => t === 'primary' || t === 'reputable').length;
  const community = docTrust.filter((t) => t === 'community').length + sourceCites;
  return { trusted, community, weak: !trusted && community < 2 };
}

export interface SkillIssue {
  gate: 'traceability' | 'versions' | 'privilege' | 'copyright' | 'cost';
  message: string;
}

/**
 * Whether text ends with a `[[Page#claim-N]]` (or `[[Page#claim-N|label]]`) link, trailing
 * spaces and `.,;:)` allowed after it. Linear: no backtracking pattern over the whole line.
 */
export function endsWithClaimLink(text: string): boolean {
  let end = text.length;
  while (end > 0 && ' \t.,;:)'.includes(text[end - 1]!)) end--;
  if (end < 4 || text[end - 1] !== ']' || text[end - 2] !== ']') return false;
  const open = text.lastIndexOf('[[', end - 2);
  if (open < 0) return false;
  const inner = text.slice(open + 2, end - 2);
  if (inner.includes('[') || inner.includes(']')) return false;
  const bar = inner.indexOf('|');
  const target = bar >= 0 ? inner.slice(0, bar) : inner;
  return /#claim-\d+\s*$/.test(target);
}

/** One stretch of a skill body that must end with a claim link, and where it is. */
interface Traced {
  text: string;
  where: string;
}

/**
 * Walk a skill/agent body (after its frontmatter): what must be traced (instructions, text before
 * the first heading, unknown sections, headings other than the fixed `##` sections), code blocks
 * outside the untraced sections, and structural problems.
 */
function walkSkill(bodyMd: string): { traced: Traced[]; problems: string[] } {
  const body = bodyMd.slice(frontmatterEnd(bodyMd));
  const traced: Traced[] = [];
  const problems: string[] = [];
  let section = '(before the first heading)';
  let untraced = false;
  let fence: string | null = null;
  let fenceWhere = '';
  let afterFence = false;
  let item: Traced | null = null;
  const lines = body.split('\n');
  for (const line of lines) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && line.trimStart().startsWith(fence)) {
        fence = null;
        afterFence = !untraced;
      }
      continue;
    }
    if (afterFence) {
      afterFence = false;
      if (!claimRefs(line).length)
        problems.push(
          `code block in ${fenceWhere} is not traced: put a [[Page#claim-N]] link on the line right after it`,
        );
    }
    if (f) {
      fence = f[1]!;
      fenceWhere = section;
      item = null;
      continue;
    }
    const h = parseHeading(line);
    if (h) {
      item = null;
      if (h[1] === '##') {
        const name = h[2].toLowerCase();
        if (!SKILL_SECTIONS.some((s) => s.toLowerCase() === name))
          problems.push(
            `unknown section "## ${h[2]}": a skill page has only ${SKILL_SECTIONS.map((s) => `## ${s}`).join(', ')}`,
          );
        section = `## ${h[2]}`;
        untraced = UNTRACED_SECTIONS.has(name);
        continue;
      }
      if (!untraced) traced.push({ text: h[2], where: `heading "${h[1]} ${h[2]}"` });
      continue;
    }
    if (untraced) continue;
    if (!line.trim()) {
      item = null;
      continue;
    }
    const li = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]/.exec(line);
    if (li) {
      item = { text: line.slice(li[0].length).trim(), where: section };
      traced.push(item);
    } else if (item && /^\s/.test(line)) item.text += ` ${line.trim()}`;
    else {
      item = { text: line.trim(), where: section };
      traced.push(item);
    }
  }
  if (fence) problems.push(`unclosed code block in ${fenceWhere}`);
  if (afterFence)
    problems.push(
      `code block in ${fenceWhere} is not traced: put a [[Page#claim-N]] link on the line right after it`,
    );
  return { traced, problems };
}

/** Instruction lines of a skill page: the `## Instructions` items and paragraph lines. */
export function instructionLines(bodyMd: string): string[] {
  return walkSkill(bodyMd)
    .traced.filter((t) => t.where.toLowerCase() === '## instructions')
    .map((t) => t.text);
}

/**
 * The app-side checks of a skill or agent page body (export runs them again):
 * traceability (every exported line outside ## Evals, ## Security review, ## Versions and
 * ## Notes — instructions, text before the first heading, other headings — ends with a
 * [[Page#claim-N]] link to a live claim that is not superseded or weak, and every contested
 * claim it cites is named in ## Notes with its link; code blocks there are followed by a claim
 * link; no other ## sections), versions (a non-empty ## Versions section), privilege
 * (tools listed explicitly in frontmatter; risky tools and any frontmatter key beyond name,
 * description, tools, model and the like — hooks, mcpServers, permissionMode… — justified in
 * ## Security review with a claim link), copyright (no quote over 50 words or 2 sentences) and
 * cost (a ## Notes mention of cost / latency when a cited claim is tagged so). `claim(target,
 * anchor)` looks up a cited claim.
 */
export function skillIssues(
  bodyMd: string,
  kind: 'skill' | 'agent',
  claim: (target: string, anchor: string) => CitedClaim | null,
  /** The page a `[[target]]` names (by default its normalized title; the server resolves aliases). */
  pageKey: (target: string) => string = normTitle,
): SkillIssue[] {
  const out: SkillIssue[] = [];
  const cited: CitedClaim[] = [];
  const contested = new Map<string, ClaimRef>();
  const { traced, problems } = walkSkill(bodyMd);
  for (const p of problems) out.push({ gate: 'traceability', message: p });
  if (!traced.some((t) => t.where.toLowerCase() === '## instructions'))
    out.push({ gate: 'traceability', message: 'no instructions under "## Instructions"' });
  for (const t of traced) {
    const short = t.text.length > 80 ? `${t.text.slice(0, 77)}…` : t.text;
    if (!endsWithClaimLink(t.text)) {
      out.push({ gate: 'traceability', message: `${t.where}: cites no claim: ${short}` });
      continue;
    }
    for (const ref of claimRefs(t.text)) {
      const c = claim(ref.target, ref.anchor);
      if (!c)
        out.push({
          gate: 'traceability',
          message: `[[${ref.target}#${ref.anchor}]] names no claim`,
        });
      else if (c.status === 'superseded')
        out.push({
          gate: 'traceability',
          message: `[[${ref.target}#${ref.anchor}]] is superseded: ${short}`,
        });
      else {
        if (c.weak)
          out.push({
            gate: 'traceability',
            message: `[[${ref.target}#${ref.anchor}]] is weak (needs a primary or reputable source, or two community ones): ${short}`,
          });
        cited.push(c);
        if (c.status === 'contested') contested.set(`${pageKey(ref.target)}#${ref.anchor}`, ref);
      }
    }
  }
  // A contested claim is named in ## Notes (with its [[Page#claim-N]] link), saying how the skill
  // handles the disagreement.
  const notesLines = sectionLines(bodyMd, 'Notes');
  const named = new Set(
    claimRefs(notesLines.join('\n')).map((r) => `${pageKey(r.target)}#${r.anchor}`),
  );
  for (const [key, ref] of contested)
    if (!named.has(key))
      out.push({
        gate: 'traceability',
        message: `[[${ref.target}#${ref.anchor}]] is contested: name it under "## Notes" (with that link) and say how the skill handles the disagreement`,
      });
  const versions = sectionLines(bodyMd, 'Versions').filter((l) => l.trim());
  if (!versions.length)
    out.push({
      gate: 'versions',
      message: 'no "## Versions": name the models, SDKs and APIs it targets',
    });
  const fm = frontmatter(bodyMd);
  const toolsKey = kind === 'skill' ? 'allowed-tools' : 'tools';
  const review = sectionLines(bodyMd, 'Security review');
  const justified = (word: string) =>
    review.some((l) => l.toLowerCase().includes(word.toLowerCase()) && claimRefs(l).length > 0);
  if (!fm) out.push({ gate: 'privilege', message: 'no frontmatter (--- name, description … ---)' });
  else {
    for (const key of ['name', 'description'])
      if (!fm.get(key)?.length)
        out.push({ gate: 'privilege', message: `frontmatter has no ${key}` });
    const tools = splitTools(fm.get(toolsKey) ?? []);
    if (!tools.length)
      out.push({
        gate: 'privilege',
        message: `frontmatter must list ${toolsKey} explicitly (least privilege)`,
      });
    for (const tool of tools.filter(riskyTool)) {
      const open = tool.indexOf('(');
      if (!justified((open >= 0 ? tool.slice(0, open) : tool).trim()))
        out.push({
          gate: 'privilege',
          message: `${tool} writes or runs anything: justify it under "## Security review" with a claim link`,
        });
    }
    for (const key of fm.keys())
      if (!PLAIN_KEYS.has(key) && !justified(key))
        out.push({
          gate: 'privilege',
          message: `frontmatter "${key}" can widen what it does: justify it under "## Security review" with a claim link, or remove it`,
        });
  }
  for (const q of longQuotes(bodyMd))
    out.push({ gate: 'copyright', message: `quote over 50 words or 2 sentences: ${q}` });
  const notes = notesLines.join(' ').toLowerCase();
  for (const tag of ['cost', 'latency'])
    if (cited.some((c) => c.tags.includes(tag)) && !notes.includes(tag))
      out.push({
        gate: 'cost',
        message: `a cited claim is tagged ${tag}: say what it means for ${tag} under "## Notes"`,
      });
  return out;
}
