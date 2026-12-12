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

describe('numbers in a claim: tolerated forms (false negatives over false positives)', () => {
  const ok = (claim: string, quote: string) =>
    expect(claimNumbersNotQuoted(claim, [quote])).toEqual([]);
  it('reads number words, scales and fractions in quotes', () => {
    ok('runs 20x faster', 'runs twenty times faster');
    ok('runs 20x faster', 'runs 20 times faster');
    ok('a 40% gain', 'a forty percent gain');
    ok('25 teams', 'twenty-five teams');
    ok('15 teams', 'fifteen teams');
    ok('200 calls', 'two hundred calls');
    ok('1,200,000 users', '1.2 million users');
    ok('1.2 million users', '1,200,000 users');
    ok('3 billion tokens', '3bn tokens');
    ok('5k requests', '5,000 requests');
    ok('5,000 requests', '5k requests');
    ok('50% of calls', 'half of the calls');
    ok('33% of calls', 'a third of the calls');
    ok('25% of calls', 'a quarter of the calls');
  });
  it('skips non-ratios, dates, ranges and product versions', () => {
    ok('on call 24/7', 'always on call');
    ok('due 3/10', 'due soon');
    ok('since March 2025', 'since spring');
    ok('on 12 Dec the API changed', 'the API changed');
    ok('a 40-60% gain', 'a gain');
    ok('a 40–60% gain', 'a gain');
    ok('works on gpt 4 and python 3.12', 'works');
  });
  it('still flags figures stated nowhere', () => {
    expect(claimNumbersNotQuoted('runs 20x faster', ['runs faster'])).toEqual(['20x']);
    expect(claimNumbersNotQuoted('3/39 attacks', ['some attacks'])).toEqual(['3/39']);
    expect(claimNumbersNotQuoted('1.2 million users', ['many users'])).toEqual(['1.2 million']);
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
  it("keeps account hosts' sections and works of others apart", () => {
    expect(publisherOf('https://huggingface.co/papers/2501.1')).toBeNull();
    expect(publisherOf('https://huggingface.co/blog/agents')).toBeNull();
    expect(publisherOf('https://huggingface.co/anthropic')).toBeNull();
    expect(publisherOf('https://huggingface.co/acme/model-x')).toBe('huggingface.co/acme');
    expect(publisherOf('https://medium.com/towards-data-science/a-post')).toBeNull();
    expect(publisherOf('https://medium.com/@alice/a-post')).toBe('medium.com/@alice');
    expect(publisherOf('https://github.com/topics/agents')).toBeNull();
    for (const u of [
      'https://stackoverflow.com/questions/1',
      'https://serverfault.stackexchange.com/q/2',
      'https://www.lesswrong.com/posts/x',
      'https://www.alignmentforum.org/posts/y',
      'https://en.wikipedia.org/wiki/Agent',
    ])
      expect(publisherOf(u)).toBeNull();
  });
  it('uses three labels under co|com|org….<cc> and hosting platforms', () => {
    expect(publisherOf('https://www.example.com.mx/a')).toBe('example.com.mx');
    expect(publisherOf('https://blog.example.co.za/a')).toBe('example.co.za');
    expect(publisherOf('https://news.example.org.br/a')).toBe('example.org.br');
    for (const host of [
      'notion.site',
      'hashnode.dev',
      'ghost.io',
      'substack.com',
      'vercel.app',
      'netlify.app',
      'pages.dev',
    ]) {
      expect(publisherOf(`https://alice.${host}/p`)).toBe(`alice.${host}`);
      expect(publisherOf(`https://alice.${host}/p`)).not.toBe(publisherOf(`https://bob.${host}/p`));
    }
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
    const numbered = (n: number) =>
      `## Key claims\n${Array.from({ length: n }, (_, i) => `${i + 1}. point [[P#claim-1]]`).join('\n')}`;
    expect(themeKeyClaimsIssue(numbered(13))).toContain('has 13 items');
    expect(themeKeyClaimsIssue(numbered(6))).toBeNull();
    expect(themeKeyClaimsIssue('## Key claims\n1) a\n2) b')).toContain('has 2 items');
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
