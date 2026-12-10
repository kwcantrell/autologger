// The screens of a space. Data comes from Study's ops; wiki bodies render with the shared views.

import type { ProposedSource, Space } from '@autologger/study-server/contract';
import { Badge, Button, Input, NativeSelect, NativeSelectOption } from '@autologger/ui';
import { DiffFigure, WikiMarkdown, type WikiResolver } from '@autologger/ui/wiki';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { studyUi } from './adapter.ts';
import { errorMessage, useOp, useWrite } from './api.ts';

const Muted = ({ children }: { children: React.ReactNode }) => (
  <p className="text-sm text-si-muted">{children}</p>
);
const ErrorText = ({ error }: { error: unknown }) =>
  error ? <p className="text-sm text-destructive">{errorMessage(error)}</p> : null;
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-3">
    <h2 className="text-lg font-semibold">{title}</h2>
    {children}
  </section>
);
const when = (iso: string) => new Date(iso).toLocaleString();
const TRUST_TONE: Record<string, string> = {
  primary: 'border-primary text-primary',
  reputable: 'border-si-line-strong text-si-fg',
  community: 'border-si-line text-si-muted',
};

// ── home ────────────────────────────────────────────────────────

export function SpaceHome({ space }: { space: Space }) {
  const changes = useOp('changes.list', { spaceId: space.id, limit: 12 });
  const pages = useOp('wiki.list', { showId: space.id, limit: 200 });
  const hub = pages.data?.pages.find((p) => p.kind === 'hub');
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-6">
        {space.description && <p className="max-w-prose text-si-muted">{space.description}</p>}
        <Section title="Topic map">
          <ul className="grid gap-2 sm:grid-cols-2">
            {space.topicMap.map((t) => {
              const page = pages.data?.pages.find((p) => p.title === t);
              return (
                <li
                  key={t}
                  className="rounded-md border border-si-line bg-si-panel px-3 py-2 text-sm"
                >
                  {page ? <Link href={`/wiki/${page.id}`}>{t}</Link> : t}
                  {!page && <span className="ml-2 text-xs text-si-muted">no page yet</span>}
                </li>
              );
            })}
          </ul>
          {hub && (
            <Link href={`/wiki/${hub.id}`} className="text-sm text-primary">
              Open the hub page
            </Link>
          )}
        </Section>
      </div>
      <Section title="Recent changes">
        {changes.data?.length ? (
          <ul className="flex flex-col gap-2 text-sm">
            {changes.data.map((c) => (
              <li key={c.id} className="border-b border-si-line pb-2">
                <div>{c.summary}</div>
                <div className="text-xs text-si-muted">
                  {c.clientName ?? c.actorName ?? 'Someone'} · {when(c.at)}
                  {c.revertedAt && ' · undone'}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Muted>Nothing yet. Connect an agent to start reading sources.</Muted>
        )}
      </Section>
    </div>
  );
}

// ── wiki ────────────────────────────────────────────────────────

export function WikiList({ spaceId, kinds }: { spaceId: string; kinds: readonly string[] }) {
  const pages = useOp('wiki.list', { showId: spaceId, limit: 500 });
  if (pages.isPending) return <Muted>Loading…</Muted>;
  if (pages.error) return <ErrorText error={pages.error} />;
  const byKind = kinds
    .map((k) => [k, pages.data.pages.filter((p) => p.kind === k)] as const)
    .filter(([, list]) => list.length);
  if (!byKind.length) return <Muted>No pages yet.</Muted>;
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      {byKind.map(([kind, list]) => (
        <Section key={kind} title={studyUi.kindLabel(kind)}>
          <ul className="flex flex-col gap-1 text-sm">
            {list.map((p) => (
              <li key={p.id}>
                <Link href={`/wiki/${p.id}`}>{p.title}</Link>
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}

function useResolver(spaceId: string): WikiResolver {
  const pages = useOp('wiki.list', { showId: spaceId, limit: 500 });
  return useMemo(() => {
    const byTitle = new Map(
      (pages.data?.pages ?? []).map((p) => [p.title.toLowerCase(), { id: p.id, title: p.title }]),
    );
    return (title: string) => byTitle.get(title.split('#')[0]!.trim().toLowerCase()) ?? null;
  }, [pages.data]);
}

function useDocTitles(spaceId: string) {
  const docs = useOp('documents.list', { spaceId, limit: 200 });
  return useMemo(() => {
    const titles = new Map((docs.data?.documents ?? []).map((d) => [d.id, d.title ?? d.url]));
    return (docId: string) => (docs.data ? (titles.get(docId) ?? null) : undefined);
  }, [docs.data]);
}

export function WikiPageScreen({ spaceId, pageId }: { spaceId: string; pageId: string }) {
  const page = useOp('wiki.get', { pageId });
  const resolve = useResolver(spaceId);
  const docTitle = useDocTitles(spaceId);
  if (page.isPending) return <Muted>Loading…</Muted>;
  if (page.error) return <ErrorText error={page.error} />;
  const p = page.data;
  return (
    <article className="flex max-w-3xl flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-xl font-semibold text-balance">{p.title}</h2>
        <Badge variant="outline">{studyUi.kindLabel(p.kind)}</Badge>
        <span className="text-xs text-si-muted">revision {p.revision}</span>
      </div>
      <WikiMarkdown body={p.bodyMd} resolve={resolve} docTitle={docTitle} />
      {p.backlinks.length > 0 && (
        <Section title="Linked from">
          <ul className="flex flex-wrap gap-2 text-sm">
            {p.backlinks.map((b) => (
              <li key={b.id}>
                <Link href={`/wiki/${b.id}`}>{b.title}</Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </article>
  );
}

// ── sources ─────────────────────────────────────────────────────

const KINDS = ['domain', 'rss', 'atom', 'arxiv_query', 'changelog'] as const;
const TIERS = ['primary', 'reputable', 'community'] as const;

export function SourcesScreen({ space }: { space: Space }) {
  const sources = useOp('sources.list', { spaceId: space.id });
  const save = useWrite('sources.save');
  const update = useWrite('spaces.update');
  const manage = space.access === 'manage';
  const [draft, setDraft] = useState({
    kind: 'domain' as (typeof KINDS)[number],
    value: '',
    trust: 'reputable' as (typeof TIERS)[number],
  });

  const current = () =>
    (sources.data?.sources ?? []).map((s) => ({
      id: s.id,
      kind: s.kind,
      value: s.value,
      trust: s.trust,
      label: s.label ?? undefined,
      notes: s.notes ?? undefined,
      pollIntervalMin: s.pollIntervalMin,
    }));
  const add = (entry: Omit<ProposedSource, 'proposedBy'>) =>
    save.mutateAsync({ spaceId: space.id, sources: [...current(), entry] });
  const confirm = async (p: ProposedSource) => {
    const { proposedBy: _, ...entry } = p;
    await add(entry);
    await update.mutateAsync({
      spaceId: space.id,
      proposedSources: space.proposedSources.filter((x) => x !== p),
    });
  };
  const dismiss = (p: ProposedSource) =>
    update.mutate({
      spaceId: space.id,
      proposedSources: space.proposedSources.filter((x) => x !== p),
    });
  const remove = (id: string) =>
    save.mutate({ spaceId: space.id, sources: current().filter((s) => s.id !== id) });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (draft.value.trim()) {
      await add(draft);
      setDraft({ ...draft, value: '' });
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <Section title="Allowlist">
        <Muted>
          Documents are fetched only from these sources. Primary: the vendor’s own docs and
          research. Reputable: peer-reviewed work, standards bodies, major labs. Community: the
          rest.
        </Muted>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="text-left text-si-muted">
              <tr>
                <th className="py-1 pr-3 font-normal">Source</th>
                <th className="py-1 pr-3 font-normal">Kind</th>
                <th className="py-1 pr-3 font-normal">Trust</th>
                <th className="py-1 font-normal">Last poll</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {sources.data?.sources.map((s) => (
                <tr key={s.id} className="border-t border-si-line">
                  <td className="py-2 pr-3">
                    <div className="break-all">{s.value}</div>
                    {s.label && <div className="text-xs text-si-muted">{s.label}</div>}
                  </td>
                  <td className="py-2 pr-3">{s.kind}</td>
                  <td className="py-2 pr-3">
                    <Badge variant="outline" className={TRUST_TONE[s.trust]}>
                      {s.trust}
                    </Badge>
                  </td>
                  <td className="py-2 text-si-muted">
                    {s.kind === 'domain' ? '—' : s.lastPolledAt ? when(s.lastPolledAt) : 'not yet'}
                    {s.pollError && <div className="text-destructive">{s.pollError}</div>}
                  </td>
                  {manage && (
                    <td className="py-2 text-right">
                      <Button size="sm" variant="ghost" onClick={() => remove(s.id)}>
                        Remove
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {manage && (
          <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
            <NativeSelect
              aria-label="Kind"
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value as typeof draft.kind })}
            >
              {KINDS.map((k) => (
                <NativeSelectOption key={k} value={k}>
                  {k}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Input
              aria-label="Domain, feed URL or arXiv query"
              className="min-w-0 flex-1"
              placeholder="example.org, a feed URL or an arXiv query"
              value={draft.value}
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            />
            <NativeSelect
              aria-label="Trust"
              value={draft.trust}
              onChange={(e) => setDraft({ ...draft, trust: e.target.value as typeof draft.trust })}
            >
              {TIERS.map((t) => (
                <NativeSelectOption key={t} value={t}>
                  {t}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button type="submit" disabled={save.isPending}>
              Add
            </Button>
          </form>
        )}
        <ErrorText error={save.error} />
      </Section>

      <Section title={`Proposed sources (${space.proposedSources.length})`}>
        {space.proposedSources.length ? (
          <ul className="flex flex-col gap-2">
            {space.proposedSources.map((p) => (
              <li
                key={`${p.kind}:${p.value}`}
                className="flex flex-wrap items-center gap-3 rounded-md border border-si-line bg-si-panel p-3 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="break-all">
                    {p.value} <span className="text-si-muted">({p.kind})</span>
                  </div>
                  <div className="text-xs text-si-muted">
                    {[p.label, p.notes, p.proposedBy && `proposed by ${p.proposedBy}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <Badge variant="outline" className={TRUST_TONE[p.trust]}>
                  {p.trust}
                </Badge>
                {manage && (
                  <>
                    <Button size="sm" onClick={() => confirm(p)}>
                      Add to allowlist
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => dismiss(p)}>
                      Dismiss
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Muted>None waiting.</Muted>
        )}
        <ErrorText error={update.error} />
      </Section>
    </div>
  );
}

// ── documents ───────────────────────────────────────────────────

export function DocumentsScreen({ spaceId }: { spaceId: string }) {
  const proposed = useOp('documents.list', { spaceId, status: 'proposed', limit: 100 });
  const approved = useOp('documents.list', { spaceId, status: 'approved', limit: 200 });
  const approve = useWrite('documents.approve');
  const reject = useWrite('documents.reject');
  const propose = useWrite('documents.propose');
  const [url, setUrl] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url.trim()) propose.mutate({ spaceId, url }, { onSuccess: () => setUrl('') });
  };
  return (
    <div className="flex flex-col gap-8">
      <Section title={`Waiting for a decision (${proposed.data?.total ?? 0})`}>
        {proposed.data?.documents.length ? (
          <ul className="flex flex-col gap-2">
            {proposed.data.documents.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center gap-3 rounded-md border border-si-line bg-si-panel p-3 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{d.title ?? d.url}</div>
                  <div className="break-all text-xs text-si-muted">{d.url}</div>
                </div>
                <Button size="sm" onClick={() => approve.mutate({ documentId: d.id })}>
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => reject.mutate({ documentId: d.id })}
                >
                  Reject
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <Muted>Nothing waiting.</Muted>
        )}
        <ErrorText error={approve.error ?? reject.error} />
      </Section>
      <Section title={`Approved documents (${approved.data?.total ?? 0})`}>
        <form onSubmit={submit} className="flex max-w-2xl flex-wrap gap-2">
          <Input
            aria-label="Document URL"
            className="min-w-0 flex-1"
            placeholder="https://… (fetched when its domain is allowlisted, else proposed)"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button type="submit" disabled={propose.isPending}>
            Add document
          </Button>
        </form>
        <ErrorText error={propose.error} />
        <ul className="flex flex-col gap-1 text-sm">
          {approved.data?.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap gap-2">
              <Link href={`/documents/${d.id}`}>{d.title ?? d.url}</Link>
              {d.trust && (
                <Badge variant="outline" className={TRUST_TONE[d.trust]}>
                  {d.trust}
                </Badge>
              )}
              {d.fetchError && <span className="text-destructive">{d.fetchError}</span>}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

/** Wrap the first occurrence of `quote` (whitespace-insensitive) in <mark>. */
function Highlighted({ text, quote }: { text: string; quote: string | null }) {
  const ref = useRef<HTMLElement>(null);
  const at = useMemo(() => {
    if (!quote) return -1;
    return text.replace(/\s+/g, ' ').indexOf(quote.replace(/\s+/g, ' '));
  }, [text, quote]);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'center' });
  }, []);
  if (at < 0 || !quote) return <>{text}</>;
  const flat = text.replace(/\s+/g, ' ');
  const len = quote.replace(/\s+/g, ' ').length;
  return (
    <>
      {flat.slice(0, at)}
      <mark ref={ref} className="rounded bg-primary/30 text-si-fg">
        {flat.slice(at, at + len)}
      </mark>
      {flat.slice(at + len)}
    </>
  );
}

export function DocumentReader({ documentId }: { spaceId: string; documentId: string }) {
  const quote = new URLSearchParams(useSearch()).get('quote');
  const [from, setFrom] = useState<string | undefined>(undefined);
  const doc = useOp('documents.read', { documentId, fromSection: from, maxChars: 60_000 });
  if (doc.isPending) return <Muted>Loading…</Muted>;
  if (doc.error) return <ErrorText error={doc.error} />;
  const d = doc.data;
  return (
    <article className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-xl font-semibold text-balance">{d.document.title ?? d.document.url}</h2>
        <a
          href={d.document.url}
          target="_blank"
          rel="noreferrer"
          className="break-all text-sm text-primary"
        >
          {d.document.url}
        </a>
        {d.snapshot && (
          <div className="text-xs text-si-muted">Snapshot fetched {when(d.snapshot.fetchedAt)}</div>
        )}
      </div>
      {!d.snapshot && <Muted>Not fetched yet: the worker is on it.</Muted>}
      {d.sections.map((s) => (
        <section key={s.path} id={`section-${s.path}`} className="flex flex-col gap-1">
          {s.heading && (
            <h3 className="font-semibold">
              <span className="mr-2 text-si-muted">{s.path}</span>
              {s.heading}
            </h3>
          )}
          <p className="whitespace-pre-wrap leading-relaxed">
            <Highlighted text={s.text} quote={quote} />
          </p>
        </section>
      ))}
      {d.nextSection && (
        <Button variant="outline" onClick={() => setFrom(d.nextSection ?? undefined)}>
          Continue reading
        </Button>
      )}
    </article>
  );
}

// ── skills, approval, export ────────────────────────────────────

export function SkillsScreen({ spaceId }: { spaceId: string }) {
  const lint = useOp('wiki.lint', { showId: spaceId });
  const pages = useOp('wiki.list', { showId: spaceId, limit: 500 });
  const dry = useOp('knowledge.export', { showId: spaceId, version: '0.0.0', dryRun: true });
  const approve = useWrite('wiki.approve');
  const skills = (pages.data?.pages ?? []).filter(
    (p) => (p.kind as string) === 'skill' || (p.kind as string) === 'agent',
  );
  if (pages.isPending) return <Muted>Loading…</Muted>;
  if (!skills.length) return <Muted>No skill or agent pages yet.</Muted>;
  return (
    <ul className="flex flex-col gap-4">
      {skills.map((s) => {
        const issues = lint.data?.study?.skills.find((x) => x.pageId === s.id)?.issues ?? [];
        const report = dry.data?.pages.find((x) => x.pageId === s.id);
        const approvedAt = report?.approvedRevision ?? null;
        return (
          <li
            key={s.id}
            className="flex flex-col gap-3 rounded-lg border border-si-line bg-si-panel p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/wiki/${s.id}`} className="font-medium">
                {s.title}
              </Link>
              <Badge variant="outline">{studyUi.kindLabel(s.kind)}</Badge>
              <span className="text-xs text-si-muted">
                revision {s.revision}
                {approvedAt ? ` · approved revision ${approvedAt}` : ' · never approved'}
              </span>
              <Button
                size="sm"
                className="ml-auto"
                disabled={issues.length > 0 || approvedAt === s.revision || approve.isPending}
                onClick={() => approve.mutate({ pageId: s.id, revision: s.revision })}
              >
                {approvedAt === s.revision ? 'Approved' : `Approve revision ${s.revision}`}
              </Button>
            </div>
            {issues.length ? (
              <ul className="flex flex-col gap-1 text-sm">
                {issues.map((i) => (
                  <li key={`${i.gate}:${i.message}`}>
                    <Badge variant="outline" className="mr-2">
                      {i.gate}
                    </Badge>
                    {i.message}
                  </li>
                ))}
              </ul>
            ) : (
              <Muted>Every gate passes for this revision.</Muted>
            )}
            {approvedAt && approvedAt !== s.revision && (
              <ApprovedDiff pageId={s.id} approved={approvedAt} />
            )}
          </li>
        );
      })}
      <ErrorText error={approve.error} />
    </ul>
  );
}

function ApprovedDiff({ pageId, approved }: { pageId: string; approved: number }) {
  const revs = useOp('wiki.revisions', { pageId });
  const page = useOp('wiki.get', { pageId });
  const from = revs.data?.find((r) => r.revision === approved)?.bodyMd;
  if (from === undefined || !page.data) return null;
  return (
    <DiffFigure from={from} to={page.data.bodyMd} label={`Changes since revision ${approved}`} />
  );
}

export function ExportsScreen({ space }: { space: Space }) {
  const [version, setVersion] = useState('0.1.0');
  const [checked, setChecked] = useState<string | null>(null);
  const dry = useOp(
    'knowledge.export',
    checked ? { showId: space.id, version: checked, dryRun: true } : null,
  );
  const run = useWrite('knowledge.export');
  const jobs = useOp('jobs.list', { spaceId: space.id, limit: 30 });
  const exports = (jobs.data ?? []).filter((j) => j.kind === 'knowledge_export');
  const target = space.exportRepo
    ? `github.com/${space.exportRepo}`
    : 'the local export repository';
  return (
    <div className="flex flex-col gap-8">
      <Section title="Export a release">
        <Muted>
          Approved skill and agent pages ship as a Claude Code plugin to {target}. Every page must
          pass its gates; a page edited since its approval blocks the release.
        </Muted>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setChecked(version);
          }}
        >
          <Input
            aria-label="Version"
            className="w-32"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
          />
          <Button type="submit" variant="outline">
            Check (dry run)
          </Button>
          {dry.data?.ok && space.access === 'manage' && (
            <Button
              type="button"
              disabled={run.isPending}
              onClick={() => run.mutate({ showId: space.id, version })}
            >
              Export {version}
            </Button>
          )}
        </form>
        <ErrorText error={dry.error ?? run.error} />
        {dry.data && (
          <div className="flex flex-col gap-2 text-sm">
            <p>{dry.data.ok ? 'Ready to export.' : 'Not ready: fix the issues below.'}</p>
            <ul className="flex flex-col gap-1">
              {dry.data.pages.map((p) => (
                <li key={p.pageId}>
                  <span className="font-medium">{p.title}</span>{' '}
                  <span className="text-si-muted">
                    {p.ships ? 'ships' : 'not approved, left out'}
                    {p.issues.length ? ` · ${p.issues.map((i) => i.message).join('; ')}` : ''}
                  </span>
                </li>
              ))}
            </ul>
            <details>
              <summary className="cursor-pointer text-si-muted">
                {dry.data.files.length} files
              </summary>
              <ul className="mt-1 font-mono text-xs">
                {dry.data.files.map((f) => (
                  <li key={f.path}>
                    {f.path} ({f.bytes} bytes)
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
      </Section>
      <Section title="History">
        {exports.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {exports.map((j) => (
              <li key={j.id}>
                {when(j.createdAt)} · {j.status}
                {j.progress && ` · ${j.progress}`}
                {j.error && <span className="text-destructive"> · {j.error}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <Muted>No exports yet.</Muted>
        )}
      </Section>
    </div>
  );
}

// ── account ─────────────────────────────────────────────────────

export function TokensScreen() {
  const tokens = useOp('tokens.list', {});
  const create = useWrite('tokens.create');
  const revoke = useWrite('tokens.revoke');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const mcpUrl = `${location.origin}/mcp`;
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">Connect an agent</h1>
      <Muted>
        Add Study as an MCP server in Claude Code: <code className="break-all">{mcpUrl}</code>, with
        a personal access token as the bearer token (claude mcp add --transport http study {mcpUrl}{' '}
        --header "Authorization: Bearer &lt;token&gt;").
      </Muted>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim())
            create.mutate(
              { name },
              {
                onSuccess: (r) => {
                  setSecret(r.token);
                  setName('');
                },
              },
            );
        }}
      >
        <Input
          aria-label="Token name"
          className="min-w-0 flex-1"
          placeholder="Token name, e.g. Claude Code on my laptop"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit">Create token</Button>
      </form>
      {secret && (
        <div className="rounded-md border border-primary p-3 text-sm">
          Copy it now; it is not shown again: <code className="break-all">{secret}</code>
        </div>
      )}
      <ul className="flex flex-col gap-2 text-sm">
        {tokens.data?.map((t) => (
          <li key={t.id} className="flex items-center gap-3 border-b border-si-line pb-2">
            <span className="flex-1">{t.name}</span>
            <span className="text-si-muted">
              {t.lastUsedAt ? `used ${when(t.lastUsedAt)}` : 'never used'}
            </span>
            <Button size="sm" variant="ghost" onClick={() => revoke.mutate({ tokenId: t.id })}>
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
