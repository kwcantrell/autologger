// The embedding client every module uses for search by meaning: an OpenAI-compatible
// `/embeddings` endpoint (EMBED_URL; Ollama locally, maybe apps/stt later). It only turns text
// into vectors. Modules add their own instructions to the input and store their own vectors;
// short texts shared across modules are cached in kernel.text_vectors (key: textHash).

import { createHash } from 'node:crypto';
import { PermanentError } from './jobs.ts';
import { EMBED_DIMS } from './schema.ts';

export interface EmbeddingConfig {
  url: string;
  apiKey: string | null;
  model: string;
}

let config: () => EmbeddingConfig | null = () => null;

/** Where the endpoint is: read on every call, so a changed setting applies at once. */
export function configureEmbeddings(get: () => EmbeddingConfig | null): void {
  config = get;
}

/** Texts per request. */
const BATCH = 32;
const TIMEOUT_MS = 120_000;

/**
 * Unit-length vectors (cosine = dot product) of `inputs`, in input order. Fails with a
 * PermanentError when no endpoint is configured, the endpoint rejects the request (400/404) or
 * the model's vectors don't fit the database (EMBED_DIMS).
 */
export async function embed(inputs: string[]): Promise<number[][]> {
  const c = config();
  if (!c) throw new PermanentError('Embeddings are not configured (EMBED_URL).');
  const { url, apiKey, model } = c;
  const out: number[][] = [];
  for (let i = 0; i < inputs.length; i += BATCH) {
    const res = await fetch(`${url}/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, input: inputs.slice(i, i + BATCH) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      const err = `Embedding request failed (${res.status}): ${body}`;
      throw res.status === 404 || res.status === 400 ? new PermanentError(err) : new Error(err);
    }
    const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
    for (const d of [...json.data].sort((a, b) => a.index - b.index)) {
      if (d.embedding.length !== EMBED_DIMS)
        throw new PermanentError(
          `EMBED_MODEL ${model} returns ${d.embedding.length} dimensions; the database stores ${EMBED_DIMS} (Qwen3-Embedding-4B).`,
        );
      const norm = Math.hypot(...d.embedding) || 1;
      out.push(d.embedding.map((x) => x / norm));
    }
  }
  return out;
}

/** A pgvector literal for a SQL parameter (`${vec}::halfvec`). */
export const vectorLiteral = (v: number[]): string =>
  `[${v.map((x) => x.toPrecision(5)).join(',')}]`;

/** md5 of model + text: the key of text_vectors. */
export const textHash = (model: string, text: string): string =>
  createHash('md5').update(`${model}\n${text}`).digest('hex');
