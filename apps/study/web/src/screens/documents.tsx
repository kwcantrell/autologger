// The space's documents: proposals waiting for a manager (with agents' triage, filterable by
// verdict), approved documents (with fetch state; a manager may withdraw one, with a note),
// withdrawn and rejected ones, plus adding a document by URL. A manager may select many proposals
// or approved documents and decide them at once (bulk.ts: one op call per document).

import type { Space } from '@nrvo/study-server/contract';
import {
  Badge,
  Button,
  Checkbox,
  Input,
  NativeSelect,
  NativeSelectOption,
  Progress,
  ProgressLabel,
  ProgressValue,
} from '@nrvo/ui';
import { useConfirm, useTextPrompt } from '@nrvo/ui/patterns';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link } from 'wouter';
import { errorMessage, type OpOutput, qk, rpc, useOp, useWrite } from '../api.ts';
import { runEach } from '../bulk.ts';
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
type Verdict = NonNullable<Doc['triageVerdict']>;
/** The proposal queue's verdict filter: '' all, 'none' no verdict. */
type VerdictFilter = '' | Verdict | 'none';
const VERDICT_FILTERS: readonly (readonly [VerdictFilter, string])[] = [
  ['', 'Any verdict'],
  ['relevant', 'Relevant'],
  ['maybe', 'Maybe'],
  ['off-topic', 'Off-topic'],
  ['none', 'No verdict'],
];
const VERDICT_TONE: Record<Verdict, string> = {
  relevant: 'border-primary text-primary',
  maybe: 'border-(--si-line-strong) text-si-fg',
  'off-topic': 'border-si-line text-si-muted',
};
const PAGE = 200;
/** Bulk actions on more documents than this ask to confirm the count first. */
const CONFIRM_OVER = 50;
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
  verdict: VerdictFilter = '',
) {
  return useOp(
    [...qk.documents(spaceId, status), verdict],
    'documents.list',
    { spaceId, status, limit, ...(verdict ? { verdict } : {}) },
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

/** Every document matching a list's filter, paged in (for "select all matching"). */
async function allMatching(spaceId: string, status: Doc['status'], verdict: VerdictFilter) {
  const docs: Doc[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await rpc('documents.list', {
      spaceId,
      status,
      limit: PAGE,
      offset,
      ...(verdict ? { verdict } : {}),
    });
    docs.push(...page.documents);
    if (page.documents.length < PAGE || docs.length >= page.total) return docs;
  }
}

/** Selected documents by id (kept as documents: their names label the failure summary). */
function useSelection() {
  const [selected, setSelected] = useState<ReadonlyMap<string, Doc>>(new Map());
  return {
    selected,
    toggle: (d: Doc, on: boolean) =>
      setSelected((m) => {
        const next = new Map(m);
        if (on) next.set(d.id, d);
        else next.delete(d.id);
        return next;
      }),
    set: (docs: readonly Doc[]) => setSelected(new Map(docs.map((d) => [d.id, d]))),
    clear: () => setSelected(new Map()),
  };
}
type Selection = ReturnType<typeof useSelection>;

type BulkAction = 'approve' | 'reject' | 'withdraw';
const BULK: Record<BulkAction, { verb: string; doing: string; done: string }> = {
  approve: { verb: 'Approve', doing: 'Approving', done: 'Approved' },
  reject: { verb: 'Reject', doing: 'Rejecting', done: 'Rejected' },
  withdraw: { verb: 'Withdraw', doing: 'Withdrawing', done: 'Withdrew' },
};

interface BulkRun {
  action: BulkAction;
  total: number;
  done: number;
  failures: { doc: Doc; message: string }[];
  finished: boolean;
}

const docName = (d: Doc) => d.title ?? d.url;
const count = (n: number) => `${n.toLocaleString()} document${n === 1 ? '' : 's'}`;

/** One decision on one document: the same human-only op the row buttons call. */
function decideOne(action: BulkAction, documentId: string, note: string) {
  if (action === 'withdraw') return rpc('documents.withdraw', { documentId, note });
  const input = { documentId, ...(note ? { note } : {}) };
  return action === 'approve' ? rpc('documents.approve', input) : rpc('documents.reject', input);
}

/**
 * The selection bar above a list: select all shown (or every match of the filter), how many are
 * selected, and the bulk actions.
 */
function SelectionBar({
  label,
  shown,
  total,
  selection,
  onSelectAllMatching,
  busy,
  children,
}: {
  label: string;
  shown: readonly Doc[];
  total: number;
  selection: Selection;
  onSelectAllMatching: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const n = selection.selected.size;
  const allShown = shown.length > 0 && shown.every((d) => selection.selected.has(d.id));
  const id = `select-all-${label}`;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-si-line px-3 py-2 text-sm">
      <label htmlFor={id} className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={allShown}
          indeterminate={n > 0 && !allShown}
          disabled={busy || !shown.length}
          onCheckedChange={(v) => (v === true ? selection.set(shown) : selection.clear())}
        />
        {n ? `${count(n)} selected` : `Select all shown (${shown.length})`}
      </label>
      {allShown && total > shown.length && n < total && (
        <Button variant="link" size="inline" disabled={busy} onClick={onSelectAllMatching}>
          Select all {total.toLocaleString()} matching
        </Button>
      )}
      {n > 0 && (
        <Button variant="link" size="inline" disabled={busy} onClick={selection.clear}>
          Clear
        </Button>
      )}
      <div className="ml-auto flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

/** A bulk run's progress, then what failed and why. */
function BulkProgress({ run, onDismiss }: { run: BulkRun; onDismiss: () => void }) {
  const { doing, done } = BULK[run.action];
  const ok = run.done - run.failures.length;
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-md border border-si-line bg-si-panel p-3 text-sm"
    >
      <Progress value={run.total ? (run.done / run.total) * 100 : 100}>
        <ProgressLabel>
          {run.finished
            ? `${done} ${count(ok)}${run.failures.length ? `; ${run.failures.length} failed` : ''}.`
            : `${doing} ${count(run.total)}…`}
        </ProgressLabel>
        <ProgressValue className="ml-auto text-si-muted">
          {() => `${run.done} / ${run.total}`}
        </ProgressValue>
      </Progress>
      {run.failures.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {run.failures.map((f) => (
            <li key={f.doc.id}>
              <span className="font-medium">{docName(f.doc)}</span>:{' '}
              <span className="text-destructive">{f.message}</span>
            </li>
          ))}
        </ul>
      )}
      {run.finished && (
        <div>
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

export function DocumentsScreen({ space }: { space: Space }) {
  const spaceId = space.id;
  const manage = space.access === 'manage';
  const canWrite = space.access !== 'read';
  const [refetching, setRefetching] = useState<Refetching>(new Map());
  const [verdict, setVerdict] = useState<VerdictFilter>('');
  const proposed = useDocs(spaceId, 'proposed', 100, undefined, verdict);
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
  const { confirm, confirmElement } = useConfirm();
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
  const proposedSel = useSelection();
  const approvedSel = useSelection();
  const [run, setRun] = useState<BulkRun | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const [selectError, setSelectError] = useState<unknown>(null);
  const qc = useQueryClient();
  const running = !!run && !run.finished;
  const deciding = approve.isPending || reject.isPending || running;

  const selectAllMatching = async (status: Doc['status'], sel: Selection) => {
    setSelectingAll(true);
    setSelectError(null);
    try {
      sel.set(await allMatching(spaceId, status, status === 'proposed' ? verdict : ''));
    } catch (e) {
      setSelectError(e);
    } finally {
      setSelectingAll(false);
    }
  };

  const runBulk = async (action: BulkAction, sel: Selection) => {
    const docs = [...sel.selected.values()];
    if (!docs.length || running) return;
    const { verb } = BULK[action];
    if (
      docs.length > CONFIRM_OVER &&
      !(await confirm({
        title: `${verb} ${count(docs.length)}?`,
        message: `This ${action === 'approve' ? 'approves' : action === 'reject' ? 'rejects' : 'withdraws'} all ${count(docs.length)} selected, one at a time. Each can be undone on its own from the change log.`,
        confirmLabel: `${verb} ${docs.length.toLocaleString()}`,
        danger: action !== 'approve',
      }))
    )
      return;
    const raw = await requestText({
      title: `${verb} ${count(docs.length)}`,
      label: action === 'withdraw' ? 'Why (shown with each)' : 'Note (optional, shown with each)',
      description:
        action === 'withdraw'
          ? 'They are no longer fetched or counted as evidence: wiki lint flags the claims citing them, and skills citing those claims cannot be exported until they are re-sourced. Each is its own change in the log, undone on its own.'
          : action === 'approve'
            ? 'Each is fetched in the background. Each is its own change in the log, undone on its own.'
            : 'Rejected documents are never fetched. Each is its own change in the log, undone on its own.',
      submitLabel: verb,
    });
    if (raw === null) return;
    const note = raw.trim();
    if (action === 'withdraw' && !note) return;
    setRun({ action, total: docs.length, done: 0, failures: [], finished: false });
    const failures = await runEach(docs, (d) => decideOne(action, d.id, note), {
      onProgress: (done) => setRun((r) => r && { ...r, done }),
    });
    const failed = failures.map((f) => ({ doc: f.item, message: errorMessage(f.error) }));
    setRun((r) => r && { ...r, failures: failed, finished: true });
    // Keep the failed ones selected, to retry or look at.
    sel.set(failures.map((f) => f.item));
    await Promise.all(invalidate().map((queryKey) => qc.invalidateQueries({ queryKey })));
  };
  const bulkButton = (action: BulkAction, sel: Selection, variant?: 'ghost' | 'outline') => (
    <Button
      size="sm"
      variant={variant}
      disabled={running || selectingAll || sel.selected.size === 0}
      onClick={() => void runBulk(action, sel)}
    >
      {BULK[action].verb}
      {sel.selected.size ? ` ${sel.selected.size.toLocaleString()}` : ''}
    </Button>
  );

  return (
    <div className="flex flex-col gap-8">
      <Section title={`Waiting for a decision${proposed.data ? ` (${proposed.data.total})` : ''}`}>
        {!manage && <Muted>A space manager approves or rejects proposed documents.</Muted>}
        <LabeledField id="doc-verdict" label="Triage verdict" className="max-w-56">
          <NativeSelect
            id="doc-verdict"
            value={verdict}
            disabled={running}
            onChange={(e) => {
              setVerdict(e.target.value as VerdictFilter);
              proposedSel.clear();
            }}
          >
            {VERDICT_FILTERS.map(([v, label]) => (
              <NativeSelectOption key={v} value={v}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </LabeledField>
        {manage && proposed.data && proposed.data.total > 0 && (
          <SelectionBar
            label="proposed"
            shown={proposed.data.documents}
            total={proposed.data.total}
            selection={proposedSel}
            busy={running || selectingAll}
            onSelectAllMatching={() => void selectAllMatching('proposed', proposedSel)}
          >
            {bulkButton('approve', proposedSel)}
            {bulkButton('reject', proposedSel, 'ghost')}
          </SelectionBar>
        )}
        {run && run.action !== 'withdraw' && (
          <BulkProgress run={run} onDismiss={() => setRun(null)} />
        )}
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
                    {manage && (
                      <Checkbox
                        aria-label={`Select ${name}`}
                        checked={proposedSel.selected.has(d.id)}
                        disabled={running}
                        onCheckedChange={(v) => proposedSel.toggle(d, v === true)}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{name}</div>
                      <div className="break-all text-xs text-si-muted">
                        {d.url}
                        {d.proposedBy && ` · proposed by ${d.proposedBy}`}
                      </div>
                      {d.note && <div className="text-xs text-si-muted">{d.note}</div>}
                      {(d.triageNote || d.triageTopic || d.triageVerdict) && (
                        <div className="mt-1 flex flex-wrap items-baseline gap-2 text-xs">
                          <span className="font-medium">Triage</span>
                          {d.triageVerdict && (
                            <Badge variant="outline" className={VERDICT_TONE[d.triageVerdict]}>
                              {d.triageVerdict}
                            </Badge>
                          )}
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
          <Muted>{verdict ? 'Nothing waiting with this verdict.' : 'Nothing waiting.'}</Muted>
        )}
        <ErrorText error={selectError} />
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
        {manage && approved.data && approved.data.total > 0 && (
          <SelectionBar
            label="approved"
            shown={approved.data.documents}
            total={approved.data.total}
            selection={approvedSel}
            busy={running || selectingAll}
            onSelectAllMatching={() => void selectAllMatching('approved', approvedSel)}
          >
            {bulkButton('withdraw', approvedSel, 'outline')}
          </SelectionBar>
        )}
        {run && run.action === 'withdraw' && (
          <BulkProgress run={run} onDismiss={() => setRun(null)} />
        )}
        {approved.error ? (
          <LoadError what="approved documents" query={approved} />
        ) : !approved.data ? (
          <Loading />
        ) : approved.data.documents.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {approved.data.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline gap-2">
                {manage && (
                  <Checkbox
                    aria-label={`Select ${d.title ?? d.url}`}
                    className="self-center"
                    checked={approvedSel.selected.has(d.id)}
                    disabled={running}
                    onCheckedChange={(v) => approvedSel.toggle(d, v === true)}
                  />
                )}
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
                    disabled={withdraw.isPending || running}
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
      {confirmElement}
    </div>
  );
}
