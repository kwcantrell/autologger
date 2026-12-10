// `/oauth/consent?request=<id>`: an agent (an MCP client such as a claude.ai connector) asks to act
// as the signed-in user. The server's /oauth/authorize sends the browser here; Approve / Deny posts
// the decision to the host's consent API and follows its redirect back to the client. The Gate
// around the routes signs the user in first (and keeps this URL).

import { Button, Card, CardContent, CardHeader, CardTitle } from '@autologger/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { errorMessage, qk, RpcError, useOp } from './api.ts';

interface ConsentRequest {
  clientName: string;
  redirectHost: string;
  scope: string;
  expiresAt: string;
}

/** The host's cookie-authenticated consent API (not an op: it is part of the OAuth server). */
async function consentApi<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/oauth/requests/${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json' },
  });
  const body = (await res.json().catch(() => null)) as
    | { ok: true; data: T }
    | { ok: false; error: { code: string; message: string } }
    | null;
  if (!body) throw new RpcError('network', `Unexpected response (${res.status}).`);
  if (!body.ok) throw new RpcError(body.error.code, body.error.message);
  return body.data;
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <Card className="mx-auto mt-10 max-w-md">
      <CardHeader>
        <CardTitle>Connect an agent</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}

export function ConsentScreen() {
  const requestId = new URLSearchParams(location.search).get('request') ?? '';
  const me = useOp(qk.me, 'me.get', {});
  const req = useQuery({
    queryKey: ['oauth-request', requestId],
    queryFn: () => consentApi<ConsentRequest>(encodeURIComponent(requestId)),
    enabled: !!requestId,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [deciding, setDeciding] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (approve: boolean) => {
    setDeciding(approve ? 'approve' : 'deny');
    setError(null);
    try {
      const { redirectTo } = await consentApi<{ redirectTo: string }>(
        `${encodeURIComponent(requestId)}/decision`,
        { method: 'POST', body: JSON.stringify({ approve }) },
      );
      window.location.assign(redirectTo);
    } catch (e) {
      setError(errorMessage(e));
      setDeciding(null);
    }
  };

  const problem = !requestId
    ? 'This link is missing its authorization request.'
    : req.error
      ? errorMessage(req.error)
      : null;
  if (problem)
    return (
      <Frame>
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
        <p className="text-sm text-si-muted">Start connecting again from your app.</p>
      </Frame>
    );
  if (!req.data || !me.data)
    return (
      <Frame>
        <p className="text-sm text-si-muted">Loading request…</p>
      </Frame>
    );

  const { clientName, redirectHost, scope } = req.data;
  const user = me.data.user;
  return (
    <Frame>
      <p className="font-semibold">{clientName} wants to access Study as you</p>
      <p className="text-sm text-si-muted">
        It will act as <span className="text-si-fg">{user.name || user.email}</span>, with exactly
        your access: it can read your spaces and documents, propose documents and sources, and write
        wiki pages. Approving sources and documents, skill approval and exports stay with you in
        this app.
      </p>
      <dl className="divide-y divide-si-line rounded-md border border-si-line px-3 text-sm">
        <div className="flex justify-between gap-3 py-2">
          <dt className="text-si-muted">Returns to</dt>
          <dd className="truncate">{redirectHost}</dd>
        </div>
        <div className="flex justify-between gap-3 py-2">
          <dt className="text-si-muted">Scope</dt>
          <dd>{scope || '—'}</dd>
        </div>
      </dl>
      <p className="text-sm text-si-muted">
        Every change it makes is logged under your name and can be undone from a space’s recent
        changes. Revoke access any time under Connect an agent.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2">
        <Button disabled={deciding !== null} onClick={() => void decide(true)}>
          {deciding === 'approve' ? 'Approving…' : 'Approve'}
        </Button>
        <Button variant="outline" disabled={deciding !== null} onClick={() => void decide(false)}>
          {deciding === 'deny' ? 'Denying…' : 'Deny'}
        </Button>
      </div>
      <p className="text-xs text-si-muted">Signed in as {user.email}</p>
    </Frame>
  );
}
