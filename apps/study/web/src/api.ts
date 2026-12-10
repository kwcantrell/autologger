// Typed client for Study's ops: POST /api/rpc/<op> → { ok, data } | { ok: false, error }, plus
// TanStack Query hooks for the screens.

import type { StudyOpName, StudyOpOutputs, studyOpInputs } from '@autologger/study-server/contract';
import {
  QueryClient,
  type UseQueryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { z } from 'zod';

export type OpInput<N extends StudyOpName> = z.input<(typeof studyOpInputs)[N]>;
export type OpOutput<N extends StudyOpName> = N extends keyof StudyOpOutputs
  ? StudyOpOutputs[N]
  : unknown;

export class RpcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function rpc<N extends StudyOpName>(op: N, input: OpInput<N>): Promise<OpOutput<N>> {
  let res: Response;
  try {
    res = await fetch(`/api/rpc/${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(input),
    });
  } catch {
    throw new RpcError('network', 'The server could not be reached.');
  }
  const body = (await res.json().catch(() => null)) as
    | { ok: true; data: OpOutput<N> }
    | { ok: false; error: { code: string; message: string } }
    | null;
  if (!body) throw new RpcError('network', `Unexpected response (${res.status}).`);
  if (!body.ok) throw new RpcError(body.error.code, body.error.message);
  return body.data;
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (n, e) =>
        !(e instanceof RpcError && ['not_found', 'unauthenticated'].includes(e.code)) && n < 2,
    },
  },
});

/** A read op as a query, keyed by op and input. */
export function useOp<N extends StudyOpName>(
  op: N,
  input: OpInput<N> | null,
  opts: Partial<UseQueryOptions<OpOutput<N>>> = {},
) {
  return useQuery<OpOutput<N>>({
    queryKey: [op, input],
    queryFn: () => rpc(op, input as OpInput<N>),
    enabled: input !== null,
    ...opts,
  });
}

/** A write op; refetches every query when it succeeds (Study's screens are small). */
export function useWrite<N extends StudyOpName>(op: N) {
  const qc = useQueryClient();
  return useMutation<OpOutput<N>, Error, OpInput<N>>({
    mutationFn: (input) => rpc(op, input),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export interface Capabilities {
  googleAuth: boolean;
  devLogin: boolean;
  storage: boolean;
  github: boolean;
  publicUrl: string;
}

export function useCapabilities() {
  return useQuery<Capabilities>({
    queryKey: ['capabilities'],
    queryFn: async () =>
      ((await (await fetch('/api/capabilities')).json()) as { data: Capabilities }).data,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
