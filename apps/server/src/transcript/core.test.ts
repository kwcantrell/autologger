import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  buildTurns,
  diffTokens,
  type EditLike,
  normTokens,
  type RWord,
  reanchor,
  textEdits,
} from './core.ts';

/** Words of `text`, 0.5 s each from `at`, speaker key `k`. */
function words(text: string, at = 0, k = 'r:run:0'): RWord[] {
  return text
    .split(' ')
    .map((w, i) => ({ w, s: at + i * 0.5, e: at + i * 0.5 + 0.4, k, lane: 0, a: null }));
}
const text = (ws: RWord[]) => ws.map((w) => w.w).join(' ');
let n = 0;
const edit = (e: Omit<EditLike, 'id'>): EditLike => ({ id: `e${n++}`, ...e });

/** Edits that turn `ws` into `to` (whole list). */
function editsTo(ws: RWord[], to: string): EditLike[] {
  return textEdits(ws, 0, ws.length, to.split(' ')).map(edit);
}

describe('diffTokens', () => {
  it('finds tight hunks on long, mostly equal lists', () => {
    const a = Array.from({ length: 5000 }, (_, i) => `w${i % 97}`);
    const b = [...a];
    b[1234] = 'X';
    b.splice(4000, 2);
    const hunks = diffTokens(a, b);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toEqual({ i0: 1234, i1: 1235, added: ['X'] });
    expect(hunks[1]!.i1 - hunks[1]!.i0).toBe(2);
    // Applying the hunks gives b.
    const out = [...a];
    for (const h of [...hunks].reverse()) out.splice(h.i0, h.i1 - h.i0, ...h.added);
    expect(out).toEqual(b);
  });
});

describe('text edits', () => {
  it('apply as tight spans and reproduce the target text', () => {
    const base = words('so I talked to doctor ing about the show today');
    const edits = editsTo(base, 'so I talked to Dr. Ng about the show today');
    expect(edits).toHaveLength(1);
    expect(edits[0]!.fromText).toBe('doctor ing');
    const out = applyEdits(
      base.map((w) => ({ ...w })),
      edits,
    );
    expect(text(out)).toBe('so I talked to Dr. Ng about the show today');
    expect(out.filter((w) => w.ed).map((w) => w.w)).toEqual(['Dr.', 'Ng']);
  });

  it('insert and delete words', () => {
    const base = words('we went to the the store');
    const edits = editsTo(base, 'then we went to the store');
    expect(text(applyEdits([...base], edits))).toBe('then we went to the store');
  });
});

describe('reanchor', () => {
  const original = words('welcome back to the show my guest today is doctor ing from Boston');
  const edits = editsTo(original, 'welcome back to the show my guest today is Dr. Ng from Boston');

  it('re-applies an edit when the new run has the same words', () => {
    const { words: out, result } = reanchor(
      original.map((w) => ({ ...w })),
      edits,
    );
    expect(result.get(edits[0]!.id)!.status).toBe('applied');
    expect(text(out)).toContain('Dr. Ng from Boston');
  });

  it('is satisfied when the new run already says it', () => {
    const better = words('welcome back to the show my guest today is Dr. Ng from Boston');
    const { words: out, result } = reanchor(better, edits);
    expect(result.get(edits[0]!.id)!.status).toBe('satisfied');
    expect(text(out)).toBe('welcome back to the show my guest today is Dr. Ng from Boston');
  });

  it('follows the words when the new run shifted the timings', () => {
    const shifted = words('welcome back to the show my guest today is doctor ing from Boston', 2.2);
    const { words: out, result } = reanchor(shifted, edits);
    const r = result.get(edits[0]!.id)!;
    expect(r.status).toBe('applied');
    expect(r.startSec).toBeGreaterThan(edits[0]!.startSec);
    expect(text(out)).toContain('is Dr. Ng from');
  });

  it('picks the nearest of repeated phrases', () => {
    // "doctor ing" twice; the edit was made on the second one.
    const base = words('doctor ing said hi and then doctor ing said bye');
    const [e] = textEdits(base, 6, 8, ['Dr.', 'Ng']).map(edit);
    // The new run drops a word before the second occurrence, so it moves 0.5 s earlier.
    const next = words('doctor ing said hi and doctor ing said bye');
    const { words: out, result } = reanchor(next, [e!]);
    expect(result.get(e!.id)!.status).toBe('applied');
    expect(text(out)).toBe('doctor ing said hi and Dr. Ng said bye');
  });

  it('conflicts instead of applying when the words are gone', () => {
    const other = words('welcome back everybody my guest today is a surprise from Boston');
    const { words: out, result } = reanchor(other, edits);
    expect(result.get(edits[0]!.id)!.status).toBe('conflict');
    expect(text(out)).toBe(text(other));
  });

  it('applies speaker edits by time and conflicts when no words are left there', () => {
    const base = words('hi there how are you');
    const sp = edit({
      kind: 'speaker',
      startSec: 1.2,
      endSec: 2.2,
      fromText: 'how are you',
      toText: null,
      key: 's:tom',
    });
    const { words: out, result } = reanchor(base, [sp]);
    expect(result.get(sp.id)!.status).toBe('applied');
    expect(out.filter((w) => w.k === 's:tom').map((w) => w.w)).toEqual(['how', 'are', 'you']);
    const gone = reanchor(words('hi'), [sp]);
    expect(gone.result.get(sp.id)!.status).toBe('conflict');
  });
});

describe('buildTurns', () => {
  it('splits at speaker changes and long pauses, with stable ids', () => {
    const ws = [
      ...words('hello there.', 0, 'r:a:0'),
      ...words('hi how are you?', 1, 'r:a:1'),
      ...words('fine thanks.', 10, 'r:a:1'),
    ];
    const label = (k: string) => ({
      label: k.endsWith('0') ? 'Ann' : 'Bob',
      speakerId: null,
      identity: k,
    });
    const turns = buildTurns('ses_1', ws, label);
    expect(turns.map((t) => [t.speaker, t.text])).toEqual([
      ['Ann', 'hello there.'],
      ['Bob', 'hi how are you?'],
      ['Bob', 'fine thanks.'],
    ]);
    expect(buildTurns('ses_1', ws, label).map((t) => t.id)).toEqual(turns.map((t) => t.id));
  });

  it('normTokens ignores case and punctuation', () => {
    expect(normTokens('Dr. Ng’s  "show"!')).toEqual(['dr', 'ng’s', 'show']);
  });
});
