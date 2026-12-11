// Skill and agent pages: what blocks each one, its agent-side gates, and approval. Approval is
// of the revision on screen (wiki.get), shown in full the first time and as a diff against the
// approved revision after that. Approval state and gates come from wiki.lint (`study.skills`).

import type { Space } from '@nrvo/study-server/contract';
import { Badge, Button } from '@nrvo/ui';
import { DiffFigure } from '@nrvo/ui/wiki';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId } from 'react';
import { Link } from 'wouter';
import { type OpOutput, qk, useOp, useWrite } from '../api.ts';
import { approvalState } from '../approval.ts';
import { ErrorText, LoadError, Loading, Muted, QueryState, when } from '../parts.tsx';

type Skill = NonNullable<OpOutput<'wiki.lint'>['study']>['skills'][number];

export function SkillsScreen({ space }: { space: Space }) {
  const lint = useOp(qk.lint(space.id), 'wiki.lint', { showId: space.id });
  return (
    <div className="flex flex-col gap-4">
      <Muted>
        A skill or agent page ships in an export only at a revision a space manager approved, and
        only while its gates (evals, trigger, security, validation) pass for that revision.
        {space.access !== 'manage' && ' Only space managers approve.'}
      </Muted>
      <QueryState what="the skill checks" query={lint}>
        {(data) => {
          const skills = data.study?.skills ?? [];
          if (!skills.length) return <Muted>No skill or agent pages yet.</Muted>;
          return (
            <ul className="flex flex-col gap-4">
              {skills.map((s) => (
                <li key={s.pageId}>
                  <SkillApproval space={space} skill={s} />
                </li>
              ))}
            </ul>
          );
        }}
      </QueryState>
    </div>
  );
}

function SkillApproval({ space, skill }: { space: Space; skill: Skill }) {
  const pageId = skill.pageId;
  const headingId = useId();
  const qc = useQueryClient();
  const page = useOp(qk.wikiPage(pageId), 'wiki.get', { pageId });
  const revisions = useOp(
    qk.wikiRevisions(pageId),
    'wiki.revisions',
    skill.approvedRevision !== null ? { pageId } : null,
  );
  const approve = useWrite('wiki.approve', () => [
    qk.lint(space.id),
    qk.wikiPage(pageId),
    qk.wikiRevisions(pageId),
    qk.changes(space.id),
    qk.exportCheckAll(space.id),
  ]);
  const p = page.data;
  // The lint result is for one revision; when the page has moved on, fetch the checks again.
  const stale = !!p && p.revision !== skill.revision;
  useEffect(() => {
    if (stale) void qc.invalidateQueries({ queryKey: qk.lint(space.id) });
  }, [stale, qc, space.id]);

  const manage = space.access === 'manage';
  const status = p ? approvalState(skill, p.revision) : null;
  // Approved and nothing it cites changed since: no diff to review, no button.
  const approved = status?.state === 'current';
  const canApprove = manage && !!p && !stale && skill.approvable && !approved;
  const onApprove = () => {
    if (!p) return;
    approve.mutate(
      { pageId, revision: p.revision },
      {
        // A conflict ("the page is now at revision N"): show it here and load the new revision.
        onError: () => {
          void qc.invalidateQueries({ queryKey: qk.wikiPage(pageId) });
          void qc.invalidateQueries({ queryKey: qk.lint(space.id) });
        },
      },
    );
  };

  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border border-si-line bg-si-panel p-4"
    >
      <header className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="font-medium">
          <Link href={`/wiki/${pageId}`}>{skill.title}</Link>
        </h3>
        <Badge variant="outline">{skill.kind === 'agent' ? 'Agent' : 'Skill'}</Badge>
        <Badge variant="outline" className={approved ? 'border-primary text-primary' : ''}>
          {approved
            ? skill.blockers.length
              ? `Approved r${skill.approvedRevision}, blocked`
              : `Approved r${skill.approvedRevision}`
            : skill.approvedRevision === null
              ? 'Never approved'
              : status?.state === 'recheck'
                ? `Approved r${skill.approvedRevision}, sources changed since`
                : `Approved r${skill.approvedRevision}, edited since`}
        </Badge>
      </header>

      {page.error ? (
        <LoadError what="this page" query={page} />
      ) : !p ? (
        <Loading />
      ) : (
        <p className="text-sm text-si-muted">
          Revision {p.revision} by {p.updatedBy?.name ?? 'someone'},{' '}
          <time dateTime={p.updatedAt}>{when(p.updatedAt)}</time>
          {stale && ` · the checks below are for revision ${skill.revision}; refreshing…`}
        </p>
      )}

      <GateTable gates={skill.gates} />

      {skill.blockers.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm">
          <h4 className="font-medium">
            {approved ? 'Blocking export until fixed' : 'Approving can’t clear these'}
          </h4>
          <ul className="flex flex-col gap-1">
            {skill.blockers.map((i) => (
              <li key={`${i.gate}:${i.message}`}>
                <Badge variant="outline" className="mr-2">
                  {i.gate}
                </Badge>
                {i.message}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        !approved && <Muted>Nothing but approval stands between this revision and an export.</Muted>
      )}

      {p && status?.state === 'recheck' && (
        <div className="flex flex-col gap-1 text-sm">
          <h4 className="font-medium">
            Changed since you approved revision {status.approvedRevision}
          </h4>
          <ul className="flex flex-col gap-1">
            {status.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <Muted>
            The page itself is unchanged. Check the cited claims or sources, then approve this
            revision again.
          </Muted>
        </div>
      )}

      {p && !approved && status?.state !== 'recheck' && (
        <details open className="flex flex-col gap-2">
          <summary className="cursor-pointer text-sm font-medium">
            {skill.approvedRevision === null
              ? `What you approve: revision ${p.revision} in full`
              : `What changed since approved revision ${skill.approvedRevision}`}
          </summary>
          <div className="mt-2">
            {skill.approvedRevision === null ? (
              <DiffFigure from="" to={p.bodyMd} label={`Revision ${p.revision} of ${p.title}`} />
            ) : revisions.error ? (
              <LoadError what="the approved revision" query={revisions} />
            ) : !revisions.data ? (
              <Loading />
            ) : (
              <DiffFigure
                from={
                  revisions.data.find((r) => r.revision === skill.approvedRevision)?.bodyMd ?? ''
                }
                to={p.bodyMd}
                label={`Changes from revision ${skill.approvedRevision} to ${p.revision} of ${p.title}`}
              />
            )}
          </div>
        </details>
      )}

      {manage && p && !approved && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={!canApprove || approve.isPending}
            aria-label={`Approve revision ${p.revision} of ${p.title}`}
            onClick={onApprove}
          >
            {approve.isPending ? 'Approving…' : `Approve revision ${p.revision}`}
          </Button>
          {!skill.approvable && !stale && (
            <span className="text-sm text-si-muted">Fix the issues above first.</span>
          )}
        </div>
      )}
      <ErrorText error={approve.error} />
    </article>
  );
}

const RESULT_TONE: Record<string, string> = {
  pass: 'border-primary text-primary',
  pass_with_notes: 'border-primary text-primary',
  fail: 'border-destructive text-destructive',
};

function GateTable({ gates }: { gates: Skill['gates'] }) {
  if (!gates.length) return <Muted>No gate results recorded yet.</Muted>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[30rem] text-sm">
        <caption className="sr-only">Agent-side gates</caption>
        <thead className="text-left text-si-muted">
          <tr>
            <th className="py-1 pr-3 font-normal">Gate</th>
            <th className="py-1 pr-3 font-normal">Result</th>
            <th className="py-1 pr-3 font-normal">Run</th>
            <th className="py-1 pr-3 font-normal">When</th>
            <th className="py-1 font-normal">For this revision</th>
          </tr>
        </thead>
        <tbody>
          {gates.map((g) => (
            <tr key={g.gate} className="border-t border-si-line">
              <td className="py-1.5 pr-3">{g.gate}</td>
              <td className="py-1.5 pr-3">
                {g.result ? (
                  <Badge variant="outline" className={RESULT_TONE[g.result]}>
                    {g.result.replaceAll('_', ' ')}
                  </Badge>
                ) : (
                  <span className="text-si-muted">not run</span>
                )}
              </td>
              <td className="py-1.5 pr-3 font-mono text-xs break-all">{g.runId ?? '—'}</td>
              <td className="py-1.5 pr-3 text-si-muted">{g.at ? when(g.at) : '—'}</td>
              <td className="py-1.5">
                {g.result ? (
                  g.current ? (
                    'yes'
                  ) : (
                    <span className="text-destructive">no, re-run it</span>
                  )
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
