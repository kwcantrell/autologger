// Connect an agent: the MCP URL and personal access tokens (create, copy once, revoke).

import { Button, Input } from '@autologger/ui';
import { useConfirm } from '@autologger/ui/patterns';
import { type FormEvent, useState } from 'react';
import { qk, useOp, useWrite } from '../api.ts';
import { ErrorText, LabeledField, LoadError, Loading, Muted, when } from '../parts.tsx';

export function TokensScreen() {
  const tokens = useOp(qk.tokens, 'tokens.list', {});
  const create = useWrite('tokens.create', () => [qk.tokens]);
  const revoke = useWrite('tokens.revoke', () => [qk.tokens]);
  const { confirm, confirmElement } = useConfirm();
  const [name, setName] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const mcpUrl = `${location.origin}/mcp`;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    create.mutate(
      { name },
      {
        onSuccess: (r) => {
          setSecret(r.token);
          setCopied(false);
          setName('');
        },
      },
    );
  };
  const copy = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const askRevoke = async (t: { id: string; name: string }) => {
    const ok = await confirm({
      title: `Revoke “${t.name}”?`,
      message: 'Agents using this token lose access at once. This cannot be undone.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (ok) revoke.mutate({ tokenId: t.id });
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">Connect an agent</h1>
      <Muted>
        Add Study as an MCP server in Claude Code: <code className="break-all">{mcpUrl}</code>, with
        a personal access token as the bearer token (claude mcp add --transport http study {mcpUrl}{' '}
        --header "Authorization: Bearer &lt;token&gt;").
      </Muted>
      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <LabeledField id="token-name" label="Token name" className="min-w-0 flex-1 basis-60">
          <Input
            id="token-name"
            placeholder="e.g. Claude Code on my laptop"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </LabeledField>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create token'}
        </Button>
      </form>
      <ErrorText error={create.error} />
      {secret && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-md border border-primary p-3 text-sm"
        >
          <span>Copy it now; it is not shown again:</span>
          <code className="min-w-0 flex-1 break-all">{secret}</code>
          <Button size="sm" variant="outline" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      )}
      {tokens.error ? (
        <LoadError what="your tokens" query={tokens} />
      ) : !tokens.data ? (
        <Loading />
      ) : tokens.data.length ? (
        <ul className="flex flex-col gap-2 text-sm">
          {tokens.data.map((t) => (
            <li key={t.id} className="flex items-center gap-3 border-b border-si-line pb-2">
              <span className="min-w-0 flex-1 break-words">{t.name}</span>
              <span className="text-si-muted">
                {t.lastUsedAt ? `used ${when(t.lastUsedAt)}` : 'never used'}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={revoke.isPending}
                aria-label={`Revoke ${t.name}`}
                onClick={() => askRevoke(t)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <Muted>No tokens yet.</Muted>
      )}
      <ErrorText error={revoke.error} />
      {confirmElement}
    </div>
  );
}
