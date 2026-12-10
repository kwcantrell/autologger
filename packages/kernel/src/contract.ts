// The kernel's wire types: safe to import from the web app (zod only, no server code).
// `@autologger/contract` re-exports these so variants keep one import.

import type { z } from 'zod';

/** Which surface a write came through (the change log's `via`). */
export type Via = 'web' | 'mcp' | 'companion' | 'worker' | 'system';

/** A user as other records show them (who created, edited or authored something). */
export interface UserRef {
  id: string;
  name: string;
}

export interface RpcError {
  code:
    | 'bad_request'
    | 'unauthenticated'
    | 'forbidden'
    | 'not_found'
    | 'conflict'
    | 'unavailable'
    | 'internal';
  message: string;
  issues?: { path: string; message: string }[];
}

export type RpcResponse<T> = { ok: true; data: T } | { ok: false; error: RpcError };

/** `['spec', 'widgets', 4, 'format']` → `spec.widgets[4].format`. */
export function issuePath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else out += out ? `.${String(p)}` : String(p);
  }
  return out;
}

/** One entry per issue; an unknown-keys issue becomes one entry per key, its path ending in the key. */
export function formatIssues(
  issues: readonly z.core.$ZodIssue[],
): { path: string; message: string }[] {
  return issues.flatMap((i) =>
    i.code === 'unrecognized_keys'
      ? i.keys.map((k) => ({
          path: issuePath([...i.path, k]),
          message: `Unknown field "${k}" (not supported here; see the tool description).`,
        }))
      : [{ path: issuePath(i.path), message: i.message }],
  );
}
