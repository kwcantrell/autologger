// Study extensions of the wiki, as pure parsing (web-safe): document citations, claims, and the
// app-side checks of skill and agent pages. They are used only when the variant turns them on
// (configureKnowledge `extensions`); AutoLogger leaves them off, and none of these forms parses
// as an AutoLogger citation.

import { maskCode, WIKI_LINK, wikiCitations } from './wikiLinks.ts';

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
  /** What is wrong with the item as written (missing status, bad date, no citation…). */
  problems: string[];
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const ANCHOR = /\{#(claim-\d+)\}/;
const META = /\s+(?:—|–|--?)\s*status\s*:/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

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
    const h = HEADING.exec(line);
    if (h && h[1]!.length <= 2) {
      inSection = h[1] === '##' && h[2]!.trim().toLowerCase() === want;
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

/** The claims of a page body (empty when it has no `## Claims` section). */
export function parseClaims(bodyMd: string, pageSessionId?: string | null): ParsedClaim[] {
  const out: ParsedClaim[] = [];
  const items = listItems(sectionLines(bodyMd, 'Claims'));
  items.forEach((raw, i) => {
    const problems: string[] = [];
    const anchor = ANCHOR.exec(raw)?.[1] ?? `claim-${i + 1}`;
    const line = raw.replace(ANCHOR, ' ');
    const meta = META.exec(line);
    const text = (meta ? line.slice(0, meta.index) : stripCitations(line))
      .replace(/\s+/g, ' ')
      .trim();
    const fields = new Map<string, string>();
    if (meta) {
      const rest = `status:${stripCitations(line.slice(meta.index + meta[0].length))}`;
      for (const part of rest.split(';')) {
        const kv = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/i.exec(part);
        if (kv) fields.set(kv[1]!.toLowerCase(), kv[2]!);
      }
    } else problems.push('no "— status: …" after the claim');
    const status = (fields.get('status') ?? '').toLowerCase();
    if (meta && !(CLAIM_STATUSES as readonly string[]).includes(status))
      problems.push(`status must be ${CLAIM_STATUSES.join(', ')}`);
    const checked = fields.get('checked') ?? '';
    if (meta && !ISO_DATE.test(checked)) problems.push('checked must be a date, YYYY-MM-DD');
    const docIds = [...new Set(docCitations(raw).map((c) => c.docId))];
    const sourceCites = wikiCitations(raw, pageSessionId).length;
    if (!docIds.length && !sourceCites) problems.push('no citation');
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

// ── Skill and agent pages ───────────────────────────────────────────────

/** The fixed sections of skill and agent pages. */
export const SKILL_SECTIONS = ['Instructions', 'Evals', 'Security review', 'Versions', 'Notes'];

/** Frontmatter `key: value` fields (lists as YAML `- item` lines or comma-separated). */
export function frontmatter(bodyMd: string): Map<string, string[]> | null {
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(bodyMd.replace(/^﻿/, ''));
  if (!m) return null;
  const out = new Map<string, string[]>();
  let key: string | null = null;
  for (const line of m[1]!.split('\n')) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1]!.toLowerCase();
      const value = kv[2]!.trim().replace(/^\[(.*)\]$/, '$1');
      out.set(
        key,
        value
          ? value
              .split(',')
              .map((v) => v.trim().replace(/^["']|["']$/g, ''))
              .filter(Boolean)
          : [],
      );
      continue;
    }
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key) out.get(key)!.push(item[1]!.trim().replace(/^["']|["']$/g, ''));
  }
  return out;
}

/** Tools that write files or run commands, or a wildcard: they need a justification. */
export function riskyTool(tool: string): boolean {
  const name = tool.replace(/\(.*$/, '').trim();
  const pattern = /\((.*)\)\s*$/.exec(tool)?.[1]?.trim();
  // A wildcard tool name (`*`, `mcp__*`) or a pattern that allows everything (`Bash(*)`).
  if (name.includes('*') || pattern === '*' || pattern === ':*') return true;
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) return true;
  // Bash without a command pattern runs anything; `Bash(npm test:*)` is narrow.
  return name === 'Bash' && !pattern;
}

/** What a skill page's checks know about a claim it cites (null: no such page or claim). */
export interface CitedClaim {
  status: string;
  tags: string[];
}

export interface SkillIssue {
  gate: 'traceability' | 'versions' | 'privilege' | 'copyright' | 'cost';
  message: string;
}

/** Instruction lines of a skill page: the `## Instructions` items and paragraph lines. */
export function instructionLines(bodyMd: string): string[] {
  const lines = sectionLines(bodyMd, 'Instructions');
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim() || HEADING.test(line)) continue;
    const item = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) out.push(item[1]!);
    else if (out.length && /^\s+\S/.test(line)) out[out.length - 1] += ` ${line.trim()}`;
    else out.push(line.trim());
  }
  return out;
}

const ENDS_WITH_CLAIM = /\[\[[^[\]]+#claim-\d+(?:\|[^[\]]*)?\]\][\s.,;:)]*$/;

/**
 * The app-side checks of a skill or agent page body (export runs them again):
 * traceability (every instruction ends with a [[Page#claim-N]] link to a live claim that is not
 * superseded), versions (a non-empty ## Versions section), privilege (tools listed explicitly in
 * frontmatter; risky tools justified in ## Security review with a claim link), copyright (no
 * quote over 50 words or 2 sentences) and cost (a ## Notes mention of cost / latency when a cited
 * claim is tagged so). `claim(target, anchor)` looks up a cited claim.
 */
export function skillIssues(
  bodyMd: string,
  kind: 'skill' | 'agent',
  claim: (target: string, anchor: string) => CitedClaim | null,
): SkillIssue[] {
  const out: SkillIssue[] = [];
  const cited: CitedClaim[] = [];
  const lines = instructionLines(bodyMd);
  if (!lines.length)
    out.push({ gate: 'traceability', message: 'no instructions under "## Instructions"' });
  for (const line of lines) {
    const short = line.length > 80 ? `${line.slice(0, 77)}…` : line;
    if (!ENDS_WITH_CLAIM.test(line)) {
      out.push({ gate: 'traceability', message: `instruction cites no claim: ${short}` });
      continue;
    }
    for (const ref of claimRefs(line)) {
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
      else cited.push(c);
    }
  }
  const versions = sectionLines(bodyMd, 'Versions').filter((l) => l.trim());
  if (!versions.length)
    out.push({
      gate: 'versions',
      message: 'no "## Versions": name the models, SDKs and APIs it targets',
    });
  const fm = frontmatter(bodyMd);
  const toolsKey = kind === 'skill' ? 'allowed-tools' : 'tools';
  if (!fm) out.push({ gate: 'privilege', message: 'no frontmatter (--- name, description … ---)' });
  else {
    for (const key of ['name', 'description'])
      if (!fm.get(key)?.length)
        out.push({ gate: 'privilege', message: `frontmatter has no ${key}` });
    const tools = fm.get(toolsKey);
    if (!tools?.length)
      out.push({
        gate: 'privilege',
        message: `frontmatter must list ${toolsKey} explicitly (least privilege)`,
      });
    else {
      const review = sectionLines(bodyMd, 'Security review');
      for (const tool of tools.filter(riskyTool)) {
        const name = tool.replace(/\(.*$/, '').trim();
        const ok = review.some((l) => l.includes(name) && claimRefs(l).length > 0);
        if (!ok)
          out.push({
            gate: 'privilege',
            message: `${tool} writes or runs anything: justify it under "## Security review" with a claim link`,
          });
      }
    }
  }
  for (const q of longQuotes(bodyMd))
    out.push({ gate: 'copyright', message: `quote over 50 words or 2 sentences: ${q}` });
  const notes = sectionLines(bodyMd, 'Notes').join(' ').toLowerCase();
  for (const tag of ['cost', 'latency'])
    if (cited.some((c) => c.tags.includes(tag)) && !notes.includes(tag))
      out.push({
        gate: 'cost',
        message: `a cited claim is tagged ${tag}: say what it means for ${tag} under "## Notes"`,
      });
  return out;
}
