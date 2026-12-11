import { describe, expect, it } from 'vitest';
import { findQuote, makeSelector, sectionAt } from './anchors.ts';
import {
  arxivCandidates,
  arxivId,
  entryScope,
  hostMatches,
  normalizeDomain,
  normalizeDomainEntry,
  normalizeUrl,
} from './urls.ts';

const TEXT = [
  'Intro\n\nKeep prompts short. Tools need clear names.',
  'Security\n\nNever trust tool output. Keep prompts short. Validate every argument before use.',
].join('\n\n');
const SECTIONS = [
  { path: '1', start: 0, end: TEXT.indexOf('Security') },
  { path: '2', start: TEXT.indexOf('Security'), end: TEXT.length },
];

describe('findQuote', () => {
  it('finds an exact quote, ignoring whitespace and quote style', () => {
    const m = findQuote(TEXT, { exact: 'Never   trust\ntool output.' })!;
    expect(m.method).toBe('exact');
    expect(TEXT.slice(m.start, m.end)).toBe('Never trust tool output.');
    const curly = findQuote('He said “use tools’ names”.', { exact: 'said "use tools\' names"' });
    expect(curly?.method).toBe('exact');
  });

  it('tells repeated quotes apart by prefix/suffix', () => {
    const second = findQuote(TEXT, {
      exact: 'Keep prompts short.',
      prefix: 'trust tool output. ',
      suffix: ' Validate every',
    })!;
    expect(second.start).toBeGreaterThan(TEXT.indexOf('Security'));
    expect(second.ambiguous).toBe(false);
    const first = findQuote(TEXT, {
      exact: 'Keep prompts short.',
      prefix: 'Intro\n\n',
      suffix: ' Tools need',
    })!;
    expect(first.start).toBe(TEXT.indexOf('Keep prompts short.'));
  });

  it('prefers the selector section on a tie, and flags ambiguity without context', () => {
    const m = findQuote(TEXT, { exact: 'Keep prompts short.' }, [
      SECTIONS[1]!.start,
      SECTIONS[1]!.end,
    ])!;
    expect(m.start).toBeGreaterThan(TEXT.indexOf('Security'));
    const bare = findQuote(TEXT, { exact: 'Keep prompts short.' })!;
    expect(bare.ambiguous).toBe(true);
  });

  it('re-anchors after an edit with a fuzzy match', () => {
    const edited = TEXT.replace(
      'Validate every argument before use.',
      'Validate every single argument before any use.',
    );
    const m = findQuote(edited, { exact: 'Validate every argument before use.' })!;
    expect(m.method).toBe('fuzzy');
    expect(m.exact).toBe('Validate every single argument before any use.');
    expect(m.score).toBeGreaterThan(0.7);
  });

  it('answers null when the quote is gone', () => {
    expect(
      findQuote(TEXT, { exact: 'Rotate credentials every ninety days without fail.' }),
    ).toBeNull();
    expect(findQuote(TEXT, { exact: '   ' })).toBeNull();
  });
});

describe('makeSelector / sectionAt', () => {
  it('records context and the section, and resolves back to the same range', () => {
    const start = TEXT.lastIndexOf('Keep prompts short.');
    const sel = makeSelector(TEXT, start, start + 'Keep prompts short.'.length, SECTIONS, 'dsn_1');
    expect(sel).toMatchObject({
      exact: 'Keep prompts short.',
      sectionPath: '2',
      snapshotId: 'dsn_1',
    });
    expect(sel.prefix!.endsWith('tool output. ')).toBe(true);
    expect(findQuote(TEXT, sel)!.start).toBe(start);
    expect(sectionAt(SECTIONS, 0)?.path).toBe('1');
  });
});

describe('urls', () => {
  it('normalizes document URLs', () => {
    expect(normalizeUrl('HTTPS://Docs.Test/a/b/?utm_source=x&id=2#frag')).toBe(
      'https://docs.test/a/b?id=2',
    );
    expect(() => normalizeUrl('file:///etc/passwd')).toThrow();
    expect(() => normalizeUrl('https://user:pw@docs.test/')).toThrow();
  });

  it('matches hosts to allowlisted domains', () => {
    expect(normalizeDomain('https://www.Anthropic.com/news')).toBe('anthropic.com');
    expect(hostMatches('docs.anthropic.com', 'anthropic.com')).toBe(true);
    expect(hostMatches('evilanthropic.com', 'anthropic.com')).toBe(false);
    expect(() => normalizeDomain('localhost')).toThrow();
  });

  it('normalizes and matches domain, wildcard and path entries', () => {
    expect(normalizeDomainEntry('https://www.GitHub.com/Anthropics/?tab=repos')).toBe(
      'github.com/Anthropics',
    );
    expect(normalizeDomainEntry('*.Claude.com')).toBe('*.claude.com');
    expect(normalizeDomainEntry('https://docs.test:8080/')).toBe('docs.test');
    expect(normalizeDomainEntry('docs.test:443/a')).toBe('docs.test/a');
    expect(normalizeDomainEntry('docs.test:8443/a/')).toBe('docs.test:8443/a');
    for (const bad of ['*.x.test/a', 'x.test/../y', 'x.test/a b', 'localhost/a', 'x.test/a%2Fb'])
      expect(() => normalizeDomainEntry(bad), bad).toThrow();
    const gh = 'github.com/anthropics';
    expect(entryScope('https://github.com/anthropics/sdk', gh)).toBe('path');
    expect(entryScope('https://www.github.com/anthropics', gh)).toBe('path');
    expect(entryScope('https://github.com/Anthropics/sdk', gh)).toBeNull();
    expect(entryScope('https://github.com/anthropics-evil/x', gh)).toBeNull();
    expect(entryScope('https://github.com/anthropics%2F..%2Fevil/x', gh)).toBeNull();
    expect(entryScope('https://github.com/anthropics/..%5cevil', gh)).toBeNull();
    expect(entryScope('https://github.com:8443/anthropics/x', gh)).toBeNull();
    expect(entryScope('https://github.com:443/anthropics/x', gh)).toBe('path');
    expect(entryScope('https://h.test:8443/a/b', 'h.test:8443/a')).toBe('path');
    expect(entryScope('https://h.test/a/b', 'h.test:8443/a')).toBeNull();
    expect(entryScope('https://gist.github.com/anthropics/x', gh)).toBeNull();
    expect(entryScope('https://anthropic.com/news', 'anthropic.com')).toBe('domain');
    expect(entryScope('https://docs.anthropic.com/x', 'anthropic.com')).toBe('subdomain');
    expect(entryScope('https://docs.anthropic.com/x', '*.anthropic.com')).toBe('domain');
    expect(entryScope('https://evilanthropic.com/x', '*.anthropic.com')).toBeNull();
  });

  it('knows arXiv URL shapes', () => {
    expect(arxivId('https://arxiv.org/abs/2501.01234v2')).toBe('2501.01234v2');
    expect(arxivId('https://arxiv.org/pdf/2501.01234.pdf')).toBe('2501.01234');
    expect(arxivId('https://example.test/abs/2501.01234')).toBeNull();
    expect(arxivCandidates('2501.01234')).toEqual([
      'https://arxiv.org/html/2501.01234',
      'https://arxiv.org/pdf/2501.01234',
    ]);
  });
});
