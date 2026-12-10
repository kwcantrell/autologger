// Export a release: check a version (dry run), choose pages to leave out, confirm, push; then
// the export jobs and what they pushed.

import type { JobSummary, Space } from '@autologger/study-server/contract';
import { Badge, Button, Checkbox, Input } from '@autologger/ui';
import { useConfirm } from '@autologger/ui/patterns';
import { type FormEvent, useState } from 'react';
import { type OpOutput, qk, useOp, useWrite } from '../api.ts';
import {
  ErrorText,
  LabeledField,
  LoadError,
  Loading,
  Muted,
  QueryState,
  Section,
  when,
} from '../parts.tsx';

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const EXPORT_KINDS = ['knowledge_export'] as const;
const active = (j: { status: string }) => j.status === 'queued' || j.status === 'running';

type Report = OpOutput<'knowledge.export'>;

export function ExportsScreen({ space }: { space: Space }) {
  const manage = space.access === 'manage';
  const jobs = useOp(
    qk.jobs(space.id, 'export'),
    'jobs.list',
    { spaceId: space.id, kinds: [...EXPORT_KINDS], limit: 30 },
    { refetchInterval: (q) => (q.state.data?.some(active) ? 2000 : false) },
  );
  const target = space.exportRepo
    ? `github.com/${space.exportRepo}`
    : 'the local export repository';
  return (
    <div className="flex flex-col gap-8">
      <Section title="Export a release">
        <Muted>
          Approved skill and agent pages ship as a Claude Code plugin to {target}, on the branch
          release/&lt;version&gt; with the tag v&lt;version&gt;. Every shipping page must pass its
          gates at its approved revision; a page edited since its approval blocks the release unless
          you leave it out.
        </Muted>
        {manage ? (
          <ExportForm space={space} target={target} jobs={jobs.data} />
        ) : (
          <Muted>Only space managers check and export releases.</Muted>
        )}
      </Section>
      <Section title="History">
        <QueryState what="export history" query={jobs}>
          {(list) =>
            list.length ? (
              <ul className="flex flex-col gap-2 text-sm">
                {list.map((j) => (
                  <li key={j.id} className="flex flex-wrap items-baseline gap-2">
                    <span className="text-si-muted">{when(j.createdAt)}</span>
                    <Badge
                      variant="outline"
                      className={
                        j.status === 'failed'
                          ? 'border-destructive text-destructive'
                          : j.status === 'done'
                            ? 'border-primary text-primary'
                            : ''
                      }
                    >
                      {j.status}
                    </Badge>
                    {j.release && <span className="font-medium">{j.release.version}</span>}
                    {j.release?.branch && <code className="text-xs">{j.release.branch}</code>}
                    {j.release?.tag && <code className="text-xs">{j.release.tag}</code>}
                    {j.release?.commit && <CommitSha sha={j.release.commit} />}
                    {!j.release?.commit && j.progress && <span>{j.progress}</span>}
                    {j.error && <span className="text-destructive">{j.error}</span>}
                    <span className="font-mono text-xs text-si-dim">{j.id}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Muted>No exports yet.</Muted>
            )
          }
        </QueryState>
      </Section>
    </div>
  );
}

function ExportForm({
  space,
  target,
  jobs,
}: {
  space: Space;
  target: string;
  /** Recent export jobs (undefined while loading): what blocks exporting a version. */
  jobs: JobSummary[] | undefined;
}) {
  const [version, setVersion] = useState('0.1.0');
  /** The version the dry run below is for; the export pushes exactly that. */
  const [checked, setChecked] = useState<string | null>(null);
  const [exclude, setExclude] = useState<string[]>([]);
  const dry = useOp(
    qk.exportCheck(space.id, checked ?? '', exclude),
    'knowledge.export',
    checked ? { showId: space.id, version: checked, dryRun: true, exclude } : null,
    { staleTime: 0, placeholderData: (prev) => prev },
  );
  const run = useWrite('knowledge.export', () => [
    qk.jobsAll(space.id),
    qk.changes(space.id),
    qk.exportCheckAll(space.id),
  ]);
  const { confirm, confirmElement } = useConfirm();
  const validVersion = SEMVER.test(version.trim());

  const check = (e: FormEvent) => {
    e.preventDefault();
    if (validVersion) setChecked(version.trim());
  };
  const ofVersion = (jobs ?? []).filter((j) => checked && j.release?.version === checked);
  /** An export of this version is queued or running: wait for it. */
  const exporting = ofVersion.some(active);
  /** This version is already pushed (or was just queued): exporting it again would only fail. */
  const pushed =
    ofVersion.some((j) => j.status === 'done') || (!!run.data?.ok && run.data.version === checked);
  const report = checked && dry.data?.version === checked ? dry.data : undefined;
  const ships = report?.pages.filter((p) => p.ships && !p.excluded) ?? [];

  const push = async () => {
    if (!checked || !report?.ok) return;
    const ok = await confirm({
      title: `Export ${checked}?`,
      message: (
        <>
          This pushes the branch <code>release/{checked}</code> and the tag <code>v{checked}</code>{' '}
          to {target}, with {ships.length} page{ships.length === 1 ? '' : 's'}:{' '}
          {ships.map((p) => p.title).join(', ') || 'none'}
          {report.excluded.length > 0 && `; ${report.excluded.length} left out on purpose`}.
        </>
      ),
      confirmLabel: `Export ${checked}`,
    });
    if (ok) run.mutate({ showId: space.id, version: checked, exclude });
  };

  return (
    <div className="flex flex-col gap-3">
      <form className="flex flex-wrap items-end gap-2" onSubmit={check}>
        <LabeledField id="export-version" label="Version" className="w-48">
          <Input
            id="export-version"
            aria-describedby="export-version-hint"
            aria-invalid={!validVersion || undefined}
            value={version}
            onChange={(e) => {
              setVersion(e.target.value);
              setChecked(null);
              run.reset();
            }}
          />
        </LabeledField>
        <Button type="submit" variant="outline" disabled={!validVersion || dry.isFetching}>
          {dry.isFetching ? 'Checking…' : 'Check (dry run)'}
        </Button>
        {report?.ok && (
          <Button
            type="button"
            disabled={run.isPending || exporting || pushed || !jobs || dry.isFetching}
            onClick={push}
          >
            {run.isPending ? 'Exporting…' : `Export ${checked}`}
          </Button>
        )}
      </form>
      <p id="export-version-hint" className="-mt-1 text-xs text-si-muted">
        Semver, e.g. 1.4.0 or 1.4.0-beta.1: the branch release/&lt;version&gt; and the tag
        v&lt;version&gt;.
      </p>
      {report?.ok && (exporting || pushed) && (
        <p role="status" className="text-sm text-si-muted">
          {exporting
            ? `An export of ${checked} is running; see History below.`
            : `${checked} is already exported: choose a new version.`}
        </p>
      )}
      {checked && dry.error && <LoadError what="the dry run" query={dry} />}
      {checked && !report && !dry.error && <Loading label="Checking…" />}
      {report && (
        <DryRunReport
          report={report}
          exclude={exclude}
          onExclude={(id, out) =>
            setExclude((xs) => (out ? [...xs, id] : xs.filter((x) => x !== id)))
          }
        />
      )}
      <ErrorText error={run.error} />
      {run.data && <RunResult result={run.data} />}
      {confirmElement}
    </div>
  );
}

function DryRunReport({
  report,
  exclude,
  onExclude,
}: {
  report: Report;
  exclude: string[];
  onExclude: (pageId: string, out: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p role="status" className={report.ok ? 'text-primary' : ''}>
        {report.ok
          ? `Ready to export ${report.version}.`
          : `Not ready: fix the issues below, or leave those pages out.`}
      </p>
      <ul className="flex flex-col gap-2">
        {report.pages.map((p) => {
          const out = exclude.includes(p.pageId);
          const id = `exclude-${p.pageId}`;
          return (
            <li key={p.pageId} className="flex flex-col gap-1 border-b border-si-line pb-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-medium">{p.title}</span>
                <span className="text-si-muted">
                  {p.excluded
                    ? 'left out'
                    : p.ships && !p.issues.length
                      ? `ships revision ${p.approvedRevision}`
                      : p.approvedRevision === null
                        ? 'never approved, not shipped'
                        : 'blocks the release'}
                </span>
                {/* An approved page can be left out (e.g. edited since its approval). */}
                {(out || (p.approvedRevision !== null && p.issues.length > 0)) && (
                  <label htmlFor={id} className="ml-auto flex items-center gap-2 text-si-muted">
                    <Checkbox
                      id={id}
                      aria-label={`Leave ${p.title} out of this release`}
                      checked={out}
                      onCheckedChange={(v) => onExclude(p.pageId, v === true)}
                    />
                    Leave out of this release
                  </label>
                )}
              </div>
              {p.issues.length > 0 && !p.excluded && (
                <ul className="flex flex-col gap-0.5 text-si-muted">
                  {p.issues.map((i) => (
                    <li key={`${i.gate}:${i.message}`}>
                      <Badge variant="outline" className="mr-2">
                        {i.gate}
                      </Badge>
                      {i.message}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <details>
        <summary className="cursor-pointer text-si-muted">
          {report.files.length} files in the plugin
        </summary>
        <ul className="mt-1 font-mono text-xs">
          {report.files.map((f) => (
            <li key={f.path}>
              {f.path} ({f.bytes} bytes)
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function RunResult({ result }: { result: Report }) {
  if (!result.ok)
    return (
      <div role="alert" className="flex flex-col gap-1 text-sm">
        <p className="text-destructive">Nothing was pushed: the release has issues.</p>
        <ul>
          {result.pages
            .filter((p) => p.issues.length && !p.excluded)
            .map((p) => (
              <li key={p.pageId}>
                {p.title}: {p.issues.map((i) => i.message).join('; ')}
              </li>
            ))}
        </ul>
      </div>
    );
  return (
    <p role="status" className="text-sm">
      Export {result.version} queued (job <span className="font-mono">{result.jobId}</span>). Its
      result appears in History below.
    </p>
  );
}

/** A commit as its short sha, the full sha in the tooltip and a copy button. */
function CommitSha({ sha }: { sha: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-1">
      <code className="text-xs" title={sha}>
        {sha.slice(0, 7)}
      </code>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Copy commit ${sha}`}
        onClick={() =>
          navigator.clipboard.writeText(sha).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </span>
  );
}
