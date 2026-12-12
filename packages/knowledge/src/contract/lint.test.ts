// Pure parts of Study's lint rules: figures in claims checked against their quotes (#588),
// publishers for the evidence rule (#577), ## Contradicts items (#582), theme key claims (#587),
// a source page's document (#579) and wiki.lint's narrowing inputs (#584).

import { describe, expect, it } from 'vitest';
import { knowledgeOpInputs } from './ops.ts';
import {
  claimNumbersNotQuoted,
  claimSupport,
  comparableUrl,
  contradictedClaims,
  parseClaims,
  publisherOf,
  sourceDocumentUrl,
  themeKeyClaimsIssue,
} from './study.ts';

describe('numbers in a claim', () => {
  it('flags figures none of the quotes state (the run-7 cases)', () => {
    expect(
      claimNumbersNotQuoted('SkillTide skills reached a 40.3% pass rate', [
        'Skills improved the pass rate on held-out tasks.',
      ]),
    ).toEqual(['40.3%']);
    expect(
      claimNumbersNotQuoted('The monitor caught 3 of 39 attacks', [
        'The monitor caught most attacks.',
      ]),
    ).toEqual(['3 of 39']);
  });
  it('tolerates formatting', () => {
    expect(claimNumbersNotQuoted('a 40.3% pass rate', ['passed 40.3 percent of tasks'])).toEqual(
      [],
    );
    expect(claimNumbersNotQuoted('a 40% pass rate', ['40.0 % passed'])).toEqual([]);
    expect(claimNumbersNotQuoted('3 of 39 attacks', ['caught 3/39 attacks'])).toEqual([]);
    expect(claimNumbersNotQuoted('3 out of 39 attacks', ['three of the 39 attacks'])).toEqual([]);
    expect(claimNumbersNotQuoted('costs $1,200 a month', ['about $1200 per month'])).toEqual([]);
    expect(claimNumbersNotQuoted('1,000 requests', ['1000 requests a day'])).toEqual([]);
  });
  it('needs both numbers of "N of M" in one quote', () => {
    expect(claimNumbersNotQuoted('3 of 39 attacks', ['3 attacks', '39 attempts'])).toEqual([
      '3 of 39',
    ]);
  });
  it('ignores single digits, model names, versions, links, anchors and fields', () => {
    expect(
      claimNumbersNotQuoted(
        'Use 3 retries with GPT-4o, claude-3-5-sonnet-20241022 and v2.1 on Claude 3.5 [[Page#claim-12]] {#claim-14}',
        ['retry'],
      ),
    ).toEqual([]);
    const [c] = parseClaims(
      '## Claims\n- Retry with backoff {#claim-21} — status: consensus; applies: Claude 4.5 (2026); checked: 2026-11-02; [d](@doc:d1#"retry with backoff")',
    );
    expect(c!.problems).toEqual([]);
  });
  it('is a claim problem in parseClaims, only for document-cited claims', () => {
    const body = [
      '## Claims',
      '- Caching cut cost by 90% — status: consensus; checked: 2026-11-02; [d](@doc:d1#"caching reduces cost")',
      '- Caching cut cost by 90% — status: consensus; checked: 2026-11-02; [talk](@rec_1:10-20)',
    ].join('\n');
    const [doc, rec] = parseClaims(body);
    expect(doc!.problems).toEqual(['number "90%" is in none of its quotes']);
    expect(rec!.problems).toEqual([]);
  });
});

describe('publishers', () => {
  it('reads registrable domains', () => {
    expect(publisherOf('https://www.strongdm.com/blog/a')).toBe('strongdm.com');
    expect(publisherOf('https://docs.strongdm.com/x')).toBe('strongdm.com');
    expect(publisherOf('https://news.bbc.co.uk/a')).toBe('bbc.co.uk');
    expect(publisherOf('https://simonw.github.io/x')).toBe('simonw.github.io');
    expect(publisherOf('https://github.com/anthropics/claude-code')).toBe('github.com/anthropics');
    expect(publisherOf('https://arxiv.org/abs/2501.1')).toBeNull();
    expect(publisherOf('not a url')).toBeNull();
  });
  it('counts community documents of one publisher as one source', () => {
    const one = claimSupport(['community', 'community'], 0, ['strongdm.com', 'strongdm.com']);
    expect(one).toMatchObject({ community: 1, weak: true, samePublisher: 'strongdm.com' });
    const two = claimSupport(['community', 'community'], 0, ['strongdm.com', 'example.com']);
    expect(two).toMatchObject({ community: 2, weak: false, samePublisher: null });
    expect(claimSupport(['community', 'community'], 0, [null, null]).weak).toBe(false);
    expect(claimSupport(['community', 'community'], 0).weak).toBe(false);
    expect(claimSupport(['community'], 1, ['strongdm.com']).weak).toBe(false);
  });
});

describe('## Contradicts', () => {
  it('reads list items only and skips (qualifies) / (partial) ones', () => {
    const body = [
      '## Contradicts',
      'None found. It complements [[Retries#claim-1]].',
      '- [[Retries#claim-2]] — says the opposite',
      '- [[Retries#claim-3]] (qualifies) — only for batch jobs',
      '- [[Retries#claim-4]] — (Partial) holds for small payloads',
      '## Supports',
      '- [[Retries#claim-5]]',
    ].join('\n');
    expect(contradictedClaims(body)).toEqual([{ target: 'Retries', anchor: 'claim-2' }]);
  });
});

describe('theme key claims', () => {
  const theme = (n: number) =>
    [
      '## Summary',
      'x',
      '## Key claims',
      ...Array.from({ length: n }, (_, i) => `- point ${i} [[P#claim-${i + 1}]]\n  continued`),
      '## Pages',
      '- [[P]]',
    ].join('\n');
  it('wants 5–12 items', () => {
    expect(themeKeyClaimsIssue(theme(5))).toBeNull();
    expect(themeKeyClaimsIssue(theme(12))).toBeNull();
    expect(themeKeyClaimsIssue(theme(13))).toContain('has 13 items');
    expect(themeKeyClaimsIssue(theme(4))).toContain('has 4 items');
    expect(themeKeyClaimsIssue('## Summary\nx')).toBeNull();
  });
});

describe('source pages', () => {
  it('reads the **Document:** link and compares URLs loosely', () => {
    const body =
      '**Hub:** [[Retries]] · **Document:** [Retry guide](https://www.example.com/guide/) · **Trust:** primary';
    expect(sourceDocumentUrl(body)).toBe('https://www.example.com/guide/');
    expect(comparableUrl('https://www.example.com/guide/')).toBe(
      comparableUrl('http://example.com/guide#top'),
    );
    expect(sourceDocumentUrl('## Summary')).toBeNull();
  });
});

describe('wiki.lint narrowing inputs', () => {
  it('are optional', () => {
    const lint = knowledgeOpInputs['wiki.lint'];
    expect(lint.parse({ showId: 's' })).toEqual({ showId: 's' });
    expect(
      lint.safeParse({
        showId: 's',
        countsOnly: true,
        only: ['claims'],
        pageIds: ['p1'],
        updatedSince: '2026-12-01',
      }).success,
    ).toBe(true);
    expect(lint.safeParse({ showId: 's', updatedSince: 'yesterday' }).success).toBe(false);
  });
});
