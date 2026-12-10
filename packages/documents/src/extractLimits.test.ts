// Hostile and oversized input: extraction must fail fast and bounded, never hang or crash.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXTRACT_LIMITS,
  ExtractRefused,
  extractDocument,
  extractHtml,
  extractPdf,
  preflightHtml,
} from './extract.ts';
import { extractIsolated } from './extractRun.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));
const nested = (n: number, tag = 'div') =>
  `<html><body>${`<${tag}>`.repeat(n)}deep${`</${tag}>`.repeat(n)}</body></html>`;

async function codeOf(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    if (e instanceof ExtractRefused) return e.code;
    throw e;
  }
  return 'ok';
}

describe('HTML pre-checks', () => {
  it('refuses deep nesting before parsing, in milliseconds', async () => {
    for (const n of [2_000, 8_000]) {
      const t0 = performance.now();
      expect(await codeOf(() => extractHtml(nested(n), 'https://x.test'))).toBe('too_deep');
      expect(performance.now() - t0).toBeLessThan(500);
    }
  });

  it('does not count elements whose end tags may be omitted, or void elements', () => {
    const html = `<html><body><ul>${'<li>item<p>para<br><img src=x>'.repeat(2_000)}</ul></body></html>`;
    expect(() => preflightHtml(html, DEFAULT_EXTRACT_LIMITS)).not.toThrow();
  });

  it('caps size and element count', async () => {
    const limits = { ...DEFAULT_EXTRACT_LIMITS, maxHtmlBytes: 1_000, maxElements: 50 };
    expect(await codeOf(() => preflightHtml('<p>'.repeat(400), limits))).toBe('too_large');
    expect(await codeOf(() => preflightHtml('<b>x</b>'.repeat(60), limits))).toBe(
      'too_many_elements',
    );
    expect(
      await codeOf(extractDocument(new Uint8Array(2_000), 'text/html', 'https://x.test', limits)),
    ).toBe('too_large');
  });

  it('caps extracted characters and sections', async () => {
    const html = fixture('article.html').toString('utf8');
    expect(
      await codeOf(() =>
        extractHtml(html, 'https://x.test', { ...DEFAULT_EXTRACT_LIMITS, maxChars: 100 }),
      ),
    ).toBe('too_much_text');
    expect(
      await codeOf(() =>
        extractHtml(html, 'https://x.test', { ...DEFAULT_EXTRACT_LIMITS, maxSections: 2 }),
      ),
    ).toBe('too_many_sections');
  });
});

describe('PDF limits', () => {
  it('refuses a PDF over the page cap before extracting', async () => {
    const limits = { ...DEFAULT_EXTRACT_LIMITS, maxPdfPages: 1 };
    expect(await codeOf(extractPdf(fixture('paper.pdf'), limits))).toBe('too_many_pages');
  });

  it('caps characters and sections', async () => {
    expect(
      await codeOf(extractPdf(fixture('paper.pdf'), { ...DEFAULT_EXTRACT_LIMITS, maxChars: 50 })),
    ).toBe('too_much_text');
    expect(
      await codeOf(extractPdf(fixture('paper.pdf'), { ...DEFAULT_EXTRACT_LIMITS, maxSections: 3 })),
    ).toBe('too_many_sections');
  });
});

describe('extractIsolated (worker thread)', () => {
  it('extracts HTML and PDF in a worker', async () => {
    const html = await extractIsolated(fixture('article.html'), 'text/html', 'https://x.test');
    expect(html?.sections.map((s) => s.heading)).toContain('Prompt chaining');
    const pdf = await extractIsolated(fixture('paper.pdf'), 'application/pdf', 'https://x.test');
    expect(pdf?.sections.map((s) => s.path)).toEqual(['0', '1', '2', '2.1', '3']);
  });

  it('passes the caps through and reports their codes', async () => {
    const limits = { ...DEFAULT_EXTRACT_LIMITS, maxPdfPages: 1 };
    expect(
      await codeOf(
        extractIsolated(fixture('paper.pdf'), 'application/pdf', 'https://x.test', { limits }),
      ),
    ).toBe('too_many_pages');
  });

  it('bounds pathological input even with the depth cap lifted: timeout or stack overflow, not a hang', async () => {
    const limits = { ...DEFAULT_EXTRACT_LIMITS, maxDepth: 1_000_000 };
    const t0 = performance.now();
    const code = await codeOf(
      extractIsolated(new TextEncoder().encode(nested(8_000)), 'text/html', 'https://x.test', {
        limits,
        timeoutMs: 3_000,
      }),
    );
    expect(['timeout', 'too_deep']).toContain(code);
    expect(performance.now() - t0).toBeLessThan(10_000);
  });

  it('times out and terminates the thread', async () => {
    const limits = { ...DEFAULT_EXTRACT_LIMITS, maxDepth: 1_000_000 };
    expect(
      await codeOf(
        extractIsolated(new TextEncoder().encode(nested(2_000)), 'text/html', 'https://x.test', {
          limits,
          timeoutMs: 200,
        }),
      ),
    ).toBe('timeout');
  });

  it('ignores messages that are not its protocol (a stray message before the reply)', async () => {
    const workerUrl = new URL('../test/strayWorker.ts', import.meta.url);
    const html = await extractIsolated(fixture('article.html'), 'text/html', 'https://x.test', {
      workerUrl,
    });
    expect(html?.sections.map((s) => s.heading)).toContain('Prompt chaining');
  });

  it('works under node --watch (the thread reports its dependencies to the parent)', async () => {
    const script = fileURLToPath(new URL('../test/watchExtract.ts', import.meta.url));
    const child = spawn(process.execPath, ['--watch', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const line = await new Promise<string>((resolve, reject) => {
        let out = '';
        const timer = setTimeout(() => reject(new Error(`no result: ${out}`)), 20_000);
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          const m = /RESULT (.*)\n/.exec(out);
          if (m) {
            clearTimeout(timer);
            resolve(m[1] ?? '');
          }
        });
      });
      expect(JSON.parse(line)).toEqual({ ok: true, text: 'Title\n\nBody text under watch.' });
    } finally {
      child.kill();
    }
  }, 30_000);
});
