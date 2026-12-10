// Export a release: where releases go (the export target, managers set it), check a version
// (dry run), choose pages to leave out, confirm, push; then the export jobs and what they pushed.

import {
  EXPORT_LICENSES,
  type ExportLicense,
  type JobSummary,
  type Space,
} from '@autologger/study-server/contract';
import {
  AUTHOR_HINT,
  AUTHOR_MAX,
  AUTHOR_RE,
  defaultPluginName,
  EXPORT_REPO_HINT,
  INSTALLATION_ID_RE,
  isExportRepo,
  PLUGIN_NAME_HINT,
  PLUGIN_NAME_RE,
} from '@autologger/study-server/exportTarget';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  RadioGroup,
  RadioGroupItem,
} from '@autologger/ui';
import { useConfirm } from '@autologger/ui/patterns';
import { type FormEvent, useState } from 'react';
import { type OpOutput, qk, useCapabilities, useOp, useWrite } from '../api.ts';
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
      <Section title="Export target">
        <Muted>
          Releases go to {target} as the plugin{' '}
          <code>{space.exportPluginName ?? defaultPluginName(space.name)}</code>.
        </Muted>
        {manage ? (
          <ExportTargetForm key={space.id} space={space} />
        ) : (
          <Muted>Only space managers change where releases go.</Muted>
        )}
      </Section>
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

type TargetKind = 'local' | 'github';

/**
 * Plugin name, license and author, and local repository or GitHub repository + App installation
 * (spaces.update).
 */
function ExportTargetForm({ space }: { space: Space }) {
  const caps = useCapabilities();
  const githubReady = caps.data?.github === true;
  const [kind, setKind] = useState<TargetKind>(space.exportRepo ? 'github' : 'local');
  const [pluginName, setPluginName] = useState(space.exportPluginName ?? '');
  const [license, setLicense] = useState<ExportLicense | ''>(space.exportLicense ?? '');
  const [author, setAuthor] = useState(space.exportAuthor ?? '');
  const [repo, setRepo] = useState(space.exportRepo ?? '');
  const [installationId, setInstallationId] = useState(space.exportInstallationId ?? '');
  const save = useWrite('spaces.update', () => [
    qk.space(space.id),
    qk.spaces,
    qk.changes(space.id),
  ]);

  const name = pluginName.trim();
  const r = repo.trim();
  const inst = installationId.trim();
  const nameOk = !name || PLUGIN_NAME_RE.test(name);
  const by = author.trim();
  const authorOk = !by || (by.length <= AUTHOR_MAX && AUTHOR_RE.test(by));
  const repoOk = isExportRepo(r);
  const instOk = INSTALLATION_ID_RE.test(inst);
  const github = kind === 'github';
  const next = {
    exportPluginName: name || null,
    exportLicense: license || null,
    exportAuthor: by || null,
    exportRepo: github ? r : null,
    exportInstallationId: github ? inst : null,
  };
  const nameChanged = next.exportPluginName !== space.exportPluginName;
  const licenseChanged = next.exportLicense !== space.exportLicense;
  const authorChanged = next.exportAuthor !== space.exportAuthor;
  const targetChanged =
    next.exportRepo !== space.exportRepo ||
    next.exportInstallationId !== space.exportInstallationId;
  const changed = nameChanged || licenseChanged || authorChanged || targetChanged;
  const valid = nameOk && authorOk;
  // A GitHub target is checked only when it changes (the server looks the installation up).
  const blocked = targetChanged && github && (!githubReady || !repoOk || !instOk);
  const edit = () => save.reset();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || blocked || !changed) return;
    save.mutate({
      spaceId: space.id,
      ...(nameChanged && { exportPluginName: next.exportPluginName }),
      ...(licenseChanged && { exportLicense: next.exportLicense }),
      ...(authorChanged && { exportAuthor: next.exportAuthor }),
      ...(targetChanged && {
        exportRepo: next.exportRepo,
        exportInstallationId: next.exportInstallationId,
      }),
    });
  };

  return (
    <form className="flex max-w-xl flex-col gap-4" onSubmit={submit}>
      <LabeledField
        id="export-plugin-name"
        label="Plugin name"
        hint={`${PLUGIN_NAME_HINT} Empty: the space name as a slug (shown).`}
      >
        <Input
          id="export-plugin-name"
          aria-describedby="export-plugin-name-hint"
          aria-invalid={!nameOk || undefined}
          placeholder={defaultPluginName(space.name)}
          value={pluginName}
          onChange={(e) => {
            setPluginName(e.target.value);
            edit();
          }}
        />
      </LabeledField>
      <div className="flex flex-wrap gap-4">
        <LabeledField
          id="export-license"
          label="License"
          hint="plugin.json and a LICENSE file with its full text. None: no LICENSE."
        >
          <NativeSelect
            id="export-license"
            aria-describedby="export-license-hint"
            value={license}
            onChange={(e) => {
              setLicense(e.target.value as ExportLicense | '');
              edit();
            }}
          >
            <NativeSelectOption value="">None</NativeSelectOption>
            {EXPORT_LICENSES.map((l) => (
              <NativeSelectOption key={l} value={l}>
                {l}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </LabeledField>
        <LabeledField
          id="export-author"
          label="Author"
          className="min-w-0 flex-1"
          hint={authorOk ? 'plugin.json author and the LICENSE copyright holder.' : AUTHOR_HINT}
        >
          <Input
            id="export-author"
            aria-describedby="export-author-hint"
            aria-invalid={!authorOk || undefined}
            maxLength={AUTHOR_MAX}
            placeholder="Your name or organization"
            autoComplete="off"
            value={author}
            onChange={(e) => {
              setAuthor(e.target.value);
              edit();
            }}
          />
        </LabeledField>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Push releases to</legend>
        <RadioGroup
          value={kind}
          onValueChange={(v) => {
            setKind(v as TargetKind);
            edit();
          }}
        >
          <Label className="flex items-center gap-2 font-normal">
            <RadioGroupItem value="local" />
            Local repository on this server
          </Label>
          <Label className="flex items-center gap-2 font-normal">
            <RadioGroupItem value="github" />
            GitHub repository
          </Label>
        </RadioGroup>
      </fieldset>
      {github && caps.data && !githubReady && (
        <Alert>
          <AlertTitle>No GitHub App on this server</AlertTitle>
          <AlertDescription>
            {/* One paragraph: the description lays its children out as rows. */}
            <p>
              The operator sets <code>GITHUB_APP_ID</code>, <code>GITHUB_APP_PRIVATE_KEY_PATH</code>{' '}
              and <code>STUDY_EXPORT_OWNERS</code> (the GitHub accounts spaces may export to). Until
              then releases can only go to the local repository.
            </p>
          </AlertDescription>
        </Alert>
      )}
      {github && (
        <div className="flex flex-col gap-3">
          <LabeledField
            id="export-repo"
            label="GitHub repository"
            hint={
              r && !repoOk
                ? EXPORT_REPO_HINT
                : 'owner/repo; the owner must be allowed on this server.'
            }
          >
            <Input
              id="export-repo"
              aria-describedby="export-repo-hint"
              aria-invalid={(!!r && !repoOk) || undefined}
              placeholder="owner/repo"
              autoComplete="off"
              spellCheck={false}
              value={repo}
              onChange={(e) => {
                setRepo(e.target.value);
                edit();
              }}
            />
          </LabeledField>
          <LabeledField
            id="export-installation"
            label="Installation id"
            className="w-48"
            hint={inst && !instOk ? 'Digits only.' : undefined}
          >
            <Input
              id="export-installation"
              aria-describedby="export-installation-hint"
              aria-invalid={(!!inst && !instOk) || undefined}
              inputMode="numeric"
              autoComplete="off"
              placeholder="12345678"
              value={installationId}
              onChange={(e) => {
                setInstallationId(e.target.value);
                edit();
              }}
            />
          </LabeledField>
          <Muted>
            Install the Study GitHub App on this repository only; the installation id is the number
            at the end of github.com/settings/installations/&lt;id&gt; (for an organization, its
            settings → GitHub Apps → Configure). Exports push only release/&lt;version&gt; branches
            and v&lt;version&gt; tags: never the default branch, never a force-push.
          </Muted>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!changed || !valid || blocked || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save target'}
        </Button>
        {save.isSuccess && !changed && (
          <span role="status" className="text-sm text-si-muted">
            Saved.
          </span>
        )}
      </div>
      <ErrorText error={save.error} />
    </form>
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
