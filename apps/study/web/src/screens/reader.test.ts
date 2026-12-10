import { describe, expect, it } from 'vitest';
import { findQuote } from './reader.tsx';

const sections = [
  { path: '1', text: 'Agents call tools.\n\nTools  return\nresults.' },
  { path: '2', text: 'Again: tools return results, and agents read them.' },
];

describe('findQuote', () => {
  it('matches across any whitespace and gives offsets in the original text', () => {
    const hit = findQuote(sections, 'Tools return results');
    expect(hit?.path).toBe('1');
    expect(sections[0]!.text.slice(hit!.start, hit!.end)).toBe('Tools  return\nresults');
  });
  it('prefers the occurrence whose prefix and suffix match', () => {
    expect(findQuote(sections, 'tools return results', 'Again:', ', and')?.path).toBe('2');
  });
  it('takes the first occurrence without context', () => {
    expect(findQuote(sections, 'agents')?.path).toBe('2');
    expect(findQuote(sections, 'Agents')?.path).toBe('1');
  });
  it('is null when the quote is not there', () => {
    expect(findQuote(sections, 'not in the text')).toBeNull();
  });
});
