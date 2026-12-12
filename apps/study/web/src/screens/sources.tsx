// The space's allowlist (sources documents are fetched from) and the sources agents proposed. Feeds
// show their last and next poll, with Poll now; a manager opts a feed into approving its items at
// once (Auto-approve items).

import type { Space } from '@nrvo/study-server/contract';
import { Badge, Button, Checkbox, Input, NativeSelect, NativeSelectOption } from '@nrvo/ui';
import { type FormEvent, useEffect, useState } from 'react';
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

const KINDS = ['domain', 'rss', 'atom', 'arxiv_query', 'changelog', 'youtube_channel'] as const;
const TIERS = ['primary', 'reputable', 'community'] as const;
/** Kinds the worker polls, and the feeds among them whose items may be approved at once. */
const POLLED = ['rss', 'atom', 'arxiv_query', 'changelog'];
const AUTO_APPROVE = ['rss', 'atom', 'arxiv_query'];

type Source = OpOutput<'sources.list'>['sources'][number];
/** A Poll now in flight: the feed's poll state when it was asked for, and when. */
interface PollMark {
  lastPolledAt: string | null;
  pollError: string | null;
  at: number;
}
const POLL_WAIT_MS = 2 * 60_000;

/** When a feed polls next: a time, or "due now" once it is (the worker queues it within a minute). */
const nextPoll = (s: Source) =>
  !s.nextPollAt ? null : Date.parse(s.nextPollAt) <= Date.now() ? 'due now' : when(s.nextPollAt);

/** A plain domain entry (no `*.`, no path): agents' proposals on its subdomains wait for a person. */
const plainDomain = (s: { kind: string; value: string }) =>
  s.kind === 'domain' && !s.value.startsWith('*.') && !s.value.includes('/');

export function SourcesScreen({ space }: { space: Space }) {
  // Feeds sent to poll now → their poll state then: "polling…" until it changes, or for at most
  // POLL_WAIT_MS (a job that never runs must not leave it spinning, or keep refetching).
  const [polling, setPolling] = useState<ReadonlyMap<string, PollMark>>(new Map());
  const isPolling = (s: Source) => {
    const m = polling.get(s.id);
    return (
      !!m &&
      m.lastPolledAt === s.lastPolledAt &&
      m.pollError === s.pollError &&
      Date.now() - m.at < POLL_WAIT_MS
    );
  };
  // Drop marks once they time out (re-renders, so the label and the refetch stop).
  useEffect(() => {
    if (!polling.size) return;
    const first = Math.min(...[...polling.values()].map((m) => m.at));
    const t = setTimeout(
      () => setPolling((p) => new Map([...p].filter(([, m]) => Date.now() - m.at < POLL_WAIT_MS))),
      Math.max(0, first + POLL_WAIT_MS - Date.now()) + 50,
    );
    return () => clearTimeout(t);
  }, [polling]);
  const sources = useOp(
    qk.sources(space.id),
    'sources.list',
    { spaceId: space.id },
    // A poll asked for now: check back until it has run.
    {
      refetchInterval: (q) =>
        polling.size > 0 && q.state.data?.sources.some(isPolling) ? 4000 : false,
    },
  );
  const manage = space.access === 'manage';
  // Single-entry changes (add / remove), never the whole list from a cached copy.
  const edit = useWrite('sources.save', () => [qk.sources(space.id), qk.changes(space.id)]);
  const resolve = useWrite('spaces.resolveProposal', () => [
    qk.sources(space.id),
    qk.space(space.id),
    qk.changes(space.id),
  ]);
  const [draft, setDraft] = useState({
    kind: 'domain' as (typeof KINDS)[number],
    value: '',
    trust: 'reputable' as (typeof TIERS)[number],
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = draft.value.trim();
    if (!value) return;
    edit.mutate(
      { spaceId: space.id, add: [{ kind: draft.kind, value, trust: draft.trust }] },
      {
        onSuccess: () => setDraft((d) => ({ ...d, value: '' })),
      },
    );
  };
  const pending = edit.isPending || resolve.isPending;
  const canWrite = space.access !== 'read';
  const poll = useWrite('sources.poll', () => [qk.sources(space.id), qk.jobsAll(space.id)]);
  const pollNow = (s: Source) =>
    poll.mutate(
      { sourceId: s.id },
      {
        onSuccess: () =>
          setPolling((m) =>
            new Map(m).set(s.id, {
              lastPolledAt: s.lastPolledAt,
              pollError: s.pollError,
              at: Date.now(),
            }),
          ),
      },
    );
  const setAutoApprove = (s: Source, on: boolean) =>
    edit.mutate({
      spaceId: space.id,
      add: [
        {
          id: s.id,
          kind: s.kind,
          value: s.value,
          trust: s.trust,
          ...(s.label ? { label: s.label } : {}),
          ...(s.notes ? { notes: s.notes } : {}),
          pollIntervalMin: s.pollIntervalMin,
          autoApprove: on,
        },
      ],
    });

  return (
    <div className="flex flex-col gap-8">
      <Section title="Allowlist">
        <Muted>
          Documents are fetched only from these sources. Primary: the vendor’s own docs and
          research. Reputable: peer-reviewed work, standards bodies, major labs. Community: the
          rest. A feed’s new items wait for you under Documents unless you tick Auto-approve items
          on it: then the items of a primary or reputable feed on an allowlisted domain are approved
          at once.
        </Muted>
        {sources.error ? (
          <LoadError what="the allowlist" query={sources} />
        ) : !sources.data ? (
          <Loading />
        ) : sources.data.sources.length === 0 ? (
          <Muted>No sources yet{manage ? ': add one below.' : '.'}</Muted>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-sm">
              <thead className="text-left text-si-muted">
                <tr>
                  <th className="py-1 pr-3 font-normal">Source</th>
                  <th className="py-1 pr-3 font-normal">Kind</th>
                  <th className="py-1 pr-3 font-normal">Trust</th>
                  <th className="py-1 font-normal">Polling</th>
                  {manage && (
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {sources.data.sources.map((s) => (
                  <tr key={s.id} className="border-t border-si-line">
                    <td className="py-2 pr-3">
                      <div className="break-all">{s.value}</div>
                      {s.label && <div className="text-xs text-si-muted">{s.label}</div>}
                      {plainDomain(s) &&
                        s.trust !== 'community' &&
                        !sources.data.sources.some(
                          (o) => o.kind === 'domain' && o.value === `*.${s.value}`,
                        ) && (
                          <div className="flex flex-wrap items-center gap-2 text-xs text-si-muted">
                            <span>
                              Agent proposals on its subdomains (docs.{s.value}…) wait for you; add
                              *.{s.value} to approve them at once.
                            </span>
                            {manage && (
                              <Button
                                variant="link"
                                size="inline"
                                disabled={pending}
                                onClick={() =>
                                  edit.mutate({
                                    spaceId: space.id,
                                    add: [
                                      {
                                        kind: 'domain',
                                        value: `*.${s.value}`,
                                        trust: s.trust,
                                        ...(s.label ? { label: s.label } : {}),
                                      },
                                    ],
                                  })
                                }
                              >
                                Also allow subdomains
                              </Button>
                            )}
                          </div>
                        )}
                      {s.kind === 'youtube_channel' && s.value.startsWith('@') && (
                        <div className="text-xs text-si-muted">
                          A handle can be given up and re-claimed by another channel: prefer the
                          channel id (UC…).
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3">{s.kind}</td>
                    <td className="py-2 pr-3">
                      <Badge variant="outline" className={TRUST_TONE[s.trust]}>
                        {s.trust}
                      </Badge>
                    </td>
                    <td className="py-2 text-si-muted">
                      {!POLLED.includes(s.kind) ? (
                        '—'
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          <span>Last: {s.lastPolledAt ? when(s.lastPolledAt) : 'not yet'}</span>
                          <span>Next: {isPolling(s) ? 'polling…' : (nextPoll(s) ?? '—')}</span>
                          {s.pollError && !isPolling(s) && (
                            <span className="text-destructive">{s.pollError}</span>
                          )}
                          {canWrite && (
                            <Button
                              variant="link"
                              size="inline"
                              disabled={poll.isPending || isPolling(s)}
                              aria-label={`Poll ${s.value} now`}
                              onClick={() => pollNow(s)}
                            >
                              {poll.isPending && poll.variables?.sourceId === s.id
                                ? 'Queuing…'
                                : 'Poll now'}
                            </Button>
                          )}
                          {poll.error && poll.variables?.sourceId === s.id && (
                            <ErrorText error={poll.error} />
                          )}
                          {AUTO_APPROVE.includes(s.kind) &&
                            (manage ? (
                              <label
                                htmlFor={`auto-${s.id}`}
                                className="flex items-center gap-2 text-si-fg"
                              >
                                <Checkbox
                                  id={`auto-${s.id}`}
                                  checked={s.autoApprove}
                                  disabled={pending}
                                  onCheckedChange={(v) => setAutoApprove(s, v === true)}
                                />
                                Auto-approve items
                              </label>
                            ) : (
                              s.autoApprove && <span>Auto-approves items</span>
                            ))}
                        </div>
                      )}
                    </td>
                    {manage && (
                      <td className="py-2 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          aria-label={`Remove ${s.value} from the allowlist`}
                          onClick={() => edit.mutate({ spaceId: space.id, remove: [s.id] })}
                        >
                          Remove
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {manage && (
          <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
            <LabeledField id="source-kind" label="Kind">
              <NativeSelect
                id="source-kind"
                value={draft.kind}
                onChange={(e) =>
                  setDraft({ ...draft, kind: e.target.value as (typeof KINDS)[number] })
                }
              >
                {KINDS.map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {k}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </LabeledField>
            <LabeledField
              id="source-value"
              label={
                draft.kind === 'youtube_channel'
                  ? 'YouTube channel id (UC…), preferred over a @handle'
                  : 'Domain, feed URL or arXiv query'
              }
              className="min-w-0 flex-1 basis-60"
            >
              <Input
                id="source-value"
                placeholder={
                  draft.kind === 'youtube_channel' ? 'UCxxxxxxxxxxxxxxxxxxxxxx' : 'example.org'
                }
                value={draft.value}
                onChange={(e) => setDraft({ ...draft, value: e.target.value })}
              />
            </LabeledField>
            <LabeledField id="source-trust" label="Trust">
              <NativeSelect
                id="source-trust"
                value={draft.trust}
                onChange={(e) =>
                  setDraft({ ...draft, trust: e.target.value as (typeof TIERS)[number] })
                }
              >
                {TIERS.map((t) => (
                  <NativeSelectOption key={t} value={t}>
                    {t}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </LabeledField>
            <Button type="submit" disabled={pending}>
              {edit.isPending ? 'Saving…' : 'Add source'}
            </Button>
          </form>
        )}
        <ErrorText error={edit.error} />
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
                    <Button
                      size="sm"
                      disabled={pending}
                      aria-label={`Add ${p.value} to the allowlist`}
                      onClick={() =>
                        resolve.mutate({
                          spaceId: space.id,
                          kind: p.kind,
                          value: p.value,
                          accept: true,
                        })
                      }
                    >
                      Add to allowlist
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      aria-label={`Dismiss ${p.value}`}
                      onClick={() =>
                        resolve.mutate({
                          spaceId: space.id,
                          kind: p.kind,
                          value: p.value,
                          accept: false,
                        })
                      }
                    >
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
        <ErrorText error={resolve.error} />
      </Section>
    </div>
  );
}
