// The space's allowlist (sources documents are fetched from) and the sources agents proposed.

import type { Space } from '@nrvo/study-server/contract';
import { Badge, Button, Input, NativeSelect, NativeSelectOption } from '@nrvo/ui';
import { type FormEvent, useState } from 'react';
import { qk, useOp, useWrite } from '../api.ts';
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

/** A plain domain entry (no `*.`, no path): agents' proposals on its subdomains wait for a person. */
const plainDomain = (s: { kind: string; value: string }) =>
  s.kind === 'domain' && !s.value.startsWith('*.') && !s.value.includes('/');

export function SourcesScreen({ space }: { space: Space }) {
  const sources = useOp(qk.sources(space.id), 'sources.list', { spaceId: space.id });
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

  return (
    <div className="flex flex-col gap-8">
      <Section title="Allowlist">
        <Muted>
          Documents are fetched only from these sources. Primary: the vendor’s own docs and
          research. Reputable: peer-reviewed work, standards bodies, major labs. Community: the
          rest.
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
                  <th className="py-1 font-normal">Last poll</th>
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
                      {s.kind === 'domain' || s.kind === 'youtube_channel'
                        ? '—'
                        : s.lastPolledAt
                          ? when(s.lastPolledAt)
                          : 'not yet'}
                      {s.pollError && <div className="text-destructive">{s.pollError}</div>}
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
