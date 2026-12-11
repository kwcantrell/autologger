// The space's documents: proposals waiting for a manager, approved documents (with fetch state;
// a manager may withdraw one, with a note), withdrawn and rejected ones, plus adding a document by
// URL.

import type { Space } from '@nrvo/study-server/contract';
import { Badge, Button, Input } from '@nrvo/ui';
import { useTextPrompt } from '@nrvo/ui/patterns';
import { type FormEvent, useState } from 'react';
import { Link } from 'wouter';
import { type OpOutput, qk, useOp, useWrite } from '../api.ts';
import {
  ErrorText,
  LabeledField,
  LoadError,
  Loading,
  Muted,
  Section,
  TRUST_TONE,
  when,
} from '../parts.tsx';

type Doc = OpOutput<'documents.list'>['documents'][number];
const notFetchedYet = (d: Doc) => !d.lastFetchedAt && !d.fetchError;

/** Documents sent for another fetch → their lastFetchedAt then (null: never fetched). */
type Refetching = ReadonlyMap<string, string | null>;
const isRefetching = (d: Doc, refetching: Refetching) =>
  refetching.has(d.id) && refetching.get(d.id) === d.lastFetchedAt;

function useDocs(
  spaceId: string,
  status: Doc['status'],
  limit: number,
  refetching: Refetching = new Map(),
) {
  return useOp(
    qk.documents(spaceId, status),
    'documents.list',
    { spaceId, status, limit },
    // Approved documents are fetched by the worker: poll until every one has been (and until
    // every "Fetch again" has come back).
    status === 'approved'
      ? {
          refetchInterval: (q) =>
            q.state.data?.documents.some((d) => notFetchedYet(d) || isRefetching(d, refetching))
              ? 4000
              : false,
        }
      : {},
  );
}

export function DocumentsScreen({ space }: { space: Space }) {
  const spaceId = space.id;
  const manage = space.access === 'manage';
  const canWrite = space.access !== 'read';
  const [refetching, setRefetching] = useState<Refetching>(new Map());
  const proposed = useDocs(spaceId, 'proposed', 100);
  const approved = useDocs(spaceId, 'approved', 200, refetching);
  const rejected = useDocs(spaceId, 'rejected', 100);
  const withdrawn = useDocs(spaceId, 'withdrawn', 100);
  const invalidate = () => [qk.documentsAll(spaceId), qk.changes(spaceId)];
  const approve = useWrite('documents.approve', invalidate);
  const reject = useWrite('documents.reject', invalidate);
  const propose = useWrite('documents.propose', invalidate);
  const refetch = useWrite('documents.refetch', invalidate);
  const withdraw = useWrite('documents.withdraw', invalidate);
  const { requestText, promptElement } = useTextPrompt();
  const withdrawDoc = async (d: Doc) => {
    const note = await requestText({
      title: 'Withdraw document',
      label: 'Why (shown with it)',
      description: `“${d.title ?? d.url}” is no longer fetched or counted as evidence: wiki lint flags the claims citing it, and skills citing those claims cannot be exported until they are re-sourced. Undo it from the change log.`,
      submitLabel: 'Withdraw',
    });
    if (note?.trim()) withdraw.mutate({ documentId: d.id, note: note.trim() });
  };
  const fetchAgain = (d: Doc) =>
    refetch.mutate(
      { documentId: d.id },
      { onSuccess: () => setRefetching((m) => new Map(m).set(d.id, d.lastFetchedAt)) },
    );
  const [url, setUrl] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url.trim()) propose.mutate({ spaceId, url }, { onSuccess: () => setUrl('') });
  };
  const deciding = approve.isPending || reject.isPending;

  return (
    <div className="flex flex-col gap-8">
      <Section title={`Waiting for a decision${proposed.data ? ` (${proposed.data.total})` : ''}`}>
        {!manage && <Muted>A space manager approves or rejects proposed documents.</Muted>}
        {proposed.error ? (
          <LoadError what="proposed documents" query={proposed} />
        ) : !proposed.data ? (
          <Loading />
        ) : proposed.data.documents.length ? (
          <ul className="flex flex-col gap-2">
            {proposed.data.documents.map((d) => {
              const name = d.title ?? d.url;
              return (
                <li
                  key={d.id}
                  className="flex flex-col gap-2 rounded-md border border-si-line bg-si-panel p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{name}</div>
                      <div className="break-all text-xs text-si-muted">
                        {d.url}
                        {d.proposedBy && ` · proposed by ${d.proposedBy}`}
                      </div>
                      {d.note && <div className="text-xs text-si-muted">{d.note}</div>}
                      {(d.triageNote || d.triageTopic) && (
                        <div className="mt-1 flex flex-wrap items-baseline gap-2 text-xs">
                          <span className="font-medium">Triage</span>
                          {d.triageTopic && <Badge variant="outline">{d.triageTopic}</Badge>}
                          {d.triageNote && <span>{d.triageNote}</span>}
                        </div>
                      )}
                    </div>
                    {manage && (
                      <>
                        <Button
                          size="sm"
                          disabled={deciding}
                          aria-label={`Approve ${name}`}
                          onClick={() => approve.mutate({ documentId: d.id })}
                        >
                          {approve.isPending && approve.variables?.documentId === d.id
                            ? 'Approving…'
                            : 'Approve'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={deciding}
                          aria-label={`Reject ${name}`}
                          onClick={() => reject.mutate({ documentId: d.id })}
                        >
                          {reject.isPending && reject.variables?.documentId === d.id
                            ? 'Rejecting…'
                            : 'Reject'}
                        </Button>
                      </>
                    )}
                  </div>
                  {approve.error && approve.variables?.documentId === d.id && (
                    <ErrorText error={approve.error} />
                  )}
                  {reject.error && reject.variables?.documentId === d.id && (
                    <ErrorText error={reject.error} />
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Muted>Nothing waiting.</Muted>
        )}
      </Section>

      <Section title={`Approved documents${approved.data ? ` (${approved.data.total})` : ''}`}>
        <form onSubmit={submit} className="flex max-w-2xl flex-wrap items-end gap-2">
          <LabeledField id="doc-url" label="Document URL" className="min-w-0 flex-1 basis-72">
            <Input
              id="doc-url"
              type="url"
              aria-describedby="doc-url-hint"
              placeholder="https://…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </LabeledField>
          <Button type="submit" disabled={propose.isPending}>
            {propose.isPending ? 'Adding…' : 'Add document'}
          </Button>
        </form>
        <p id="doc-url-hint" className="-mt-1 text-xs text-si-muted">
          Fetched at once when its domain is on the allowlist; otherwise proposed for a manager to
          decide.
        </p>
        <ErrorText error={propose.error} />
        {approved.error ? (
          <LoadError what="approved documents" query={approved} />
        ) : !approved.data ? (
          <Loading />
        ) : approved.data.documents.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {approved.data.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline gap-2">
                <Link href={`/documents/${d.id}`}>{d.title ?? d.url}</Link>
                {d.trust && (
                  <Badge variant="outline" className={TRUST_TONE[d.trust]}>
                    {d.trust}
                  </Badge>
                )}
                {(notFetchedYet(d) || isRefetching(d, refetching)) && (
                  <span className="text-si-muted">fetching…</span>
                )}
                {d.fetchError && !isRefetching(d, refetching) && (
                  <>
                    <span className="text-destructive">{d.fetchError}</span>
                    {canWrite && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={refetch.isPending}
                        aria-label={`Fetch ${d.title ?? d.url} again`}
                        onClick={() => fetchAgain(d)}
                      >
                        {refetch.isPending && refetch.variables?.documentId === d.id
                          ? 'Queuing…'
                          : 'Fetch again'}
                      </Button>
                    )}
                  </>
                )}
                {manage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={withdraw.isPending}
                    aria-label={`Withdraw ${d.title ?? d.url}`}
                    onClick={() => void withdrawDoc(d)}
                  >
                    {withdraw.isPending && withdraw.variables?.documentId === d.id
                      ? 'Withdrawing…'
                      : 'Withdraw'}
                  </Button>
                )}
                {refetch.error && refetch.variables?.documentId === d.id && (
                  <ErrorText error={refetch.error} />
                )}
                {withdraw.error && withdraw.variables?.documentId === d.id && (
                  <ErrorText error={withdraw.error} />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Muted>No approved documents yet.</Muted>
        )}
      </Section>

      <Section title={`Withdrawn${withdrawn.data ? ` (${withdrawn.data.total})` : ''}`}>
        {withdrawn.error ? (
          <LoadError what="withdrawn documents" query={withdrawn} />
        ) : !withdrawn.data ? (
          <Loading />
        ) : withdrawn.data.documents.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {withdrawn.data.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span>{d.title ?? d.url}</span>
                  <span className="break-all text-xs text-si-muted">
                    {d.url}
                    {d.decidedAt && ` · withdrawn ${when(d.decidedAt)}`}
                  </span>
                  {d.note && <span className="text-xs text-si-muted">{d.note}</span>}
                  {approve.error && approve.variables?.documentId === d.id && (
                    <ErrorText error={approve.error} />
                  )}
                </div>
                {manage && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={deciding}
                    aria-label={`Approve ${d.title ?? d.url} again`}
                    onClick={() => approve.mutate({ documentId: d.id })}
                  >
                    {approve.isPending && approve.variables?.documentId === d.id
                      ? 'Approving…'
                      : 'Approve again'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Muted>None withdrawn.</Muted>
        )}
      </Section>

      <Section title={`Rejected${rejected.data ? ` (${rejected.data.total})` : ''}`}>
        {rejected.error ? (
          <LoadError what="rejected documents" query={rejected} />
        ) : !rejected.data ? (
          <Loading />
        ) : rejected.data.documents.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {rejected.data.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline gap-2">
                <span>{d.title ?? d.url}</span>
                <span className="break-all text-xs text-si-muted">
                  {d.url}
                  {d.decidedAt && ` · rejected ${when(d.decidedAt)}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Muted>None rejected.</Muted>
        )}
      </Section>
      {promptElement}
    </div>
  );
}
