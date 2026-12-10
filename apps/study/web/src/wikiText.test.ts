import { describe, expect, it } from 'vitest';
import { pageFacts, readableClaimLinks, slug, withFragments } from './wikiText.ts';

const body = `**Hub:** [[RAG retrieval pipelines]]

## Summary
Chunks matter ([[Chunking strategy#claim-2]], [[Chunk overlap]]).

## Claims
- Overlap helps. {#claim-1} — status: contested; applies: DPR; checked: 2026-12-10; [DPR](@doc:doc_a#"overlapping passages")
- Defaults differ. {#claim-2} — status: consensus; applies: OpenAI; checked: 2026-12-10; [OpenAI](@doc:doc_b#"800 tokens") [OpenAI](@doc:doc_b#"400 tokens")
`;

describe('pageFacts', () => {
  it('counts claims by status, citations and documents, and finds links and the hub', () => {
    const f = pageFacts(body);
    expect(f.claims).toBe(2);
    expect(f.claimStatus).toEqual({ contested: 1, consensus: 1 });
    expect(f.citations).toBe(3);
    expect(f.docIds).toEqual(['doc_a', 'doc_b']);
    expect(f.links).toEqual(['RAG retrieval pipelines', 'Chunking strategy', 'Chunk overlap']);
    expect(f.hub).toBe('RAG retrieval pipelines');
  });
});

describe('readableClaimLinks', () => {
  it('labels claim links with the page and claim number, or the number alone on the page', () => {
    expect(readableClaimLinks('see [[Chunking strategy#claim-2]]', 'Other')).toBe(
      'see [[Chunking strategy#claim-2|Chunking strategy, claim 2]]',
    );
    expect(readableClaimLinks('see [[chunking strategy#claim-2]]', 'Chunking strategy')).toBe(
      'see [[chunking strategy#claim-2|claim 2]]',
    );
    expect(readableClaimLinks('[[Page|label]]', 'X')).toBe('[[Page|label]]');
  });
});

describe('withFragments', () => {
  const resolve = withFragments((t) =>
    t.toLowerCase() === 'chunking strategy' ? { id: 'wiki_c', title: 'Chunking strategy' } : null,
  );
  it('keeps the fragment on the resolved id', () => {
    expect(resolve('Chunking strategy#claim-2')).toEqual({
      id: 'wiki_c#claim-2',
      title: 'Chunking strategy',
    });
    expect(resolve('Chunking strategy')?.id).toBe('wiki_c');
    expect(resolve('Nope#claim-1')).toBeNull();
  });
});

describe('slug', () => {
  it('makes unique ids', () => {
    const taken = new Set<string>();
    expect(slug('Claims', taken)).toBe('claims');
    expect(slug('Claims', taken)).toBe('claims-2');
    expect(slug('Évaluation & tests', taken)).toBe('evaluation-tests');
  });
});
