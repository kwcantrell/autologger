// The Study extension ops: agent-side gate results, human approval of skill/agent page revisions,
// and the plugin export. Registered by importing `@nrvo/knowledge/ops/study` — only a
// variant that turns the extensions on does (AutoLogger never imports this file). The variant
// also registers wikiGateResultChangeEntity and wikiApprovalChangeEntity for undo, and runs
// runKnowledgeExport for the export job.

import {
  badRequest,
  type Ctx,
  conflict,
  defineOp,
  forbidden,
  newId,
  notFound,
  snapshot,
  unavailable,
} from '@nrvo/kernel';
import { and, asc, count, eq, gt, inArray, isNull, type SQL, sql } from 'drizzle-orm';

import { knowledgeExtensions, knowledgeHost } from '../config.ts';
import type { ClaimHit, ExportResult, GateRecord } from '../contract/index.ts';
import type { ExportJob, ExportPushResult } from '../host.ts';
import {
  wikiApprovals as approvals,
  wikiClaims as claims,
  wikiGateResults as gates,
  wikiPages as pages,
} from '../schema.ts';
import { buildExport, gateStates, isCurrent, skillKindOf, skillReport } from '../study.ts';
import { layerOf, loadPage, requireSpace, wikiNames } from '../wiki.ts';

/** Gate results a page takes per hour (wiki.recordGate refuses more with conflict). */
export const GATE_RECORDS_PER_HOUR = 30;

function skillPage(kind: string): 'skill' | 'agent' {
  const sk = skillKindOf(knowledgeExtensions(), kind);
  if (!sk) throw badRequest('Only skill and agent pages have gates and approvals.');
  return sk;
}

defineOp({
  name: 'wiki.claims',
  description:
    'Search the claims of a space wiki (spaceId = the space id; showId also works) one claim at a time, instead of reading whole practice, pattern and risk pages: query (optional; English stemming, web search syntax — words ANDed, "quoted phrases", -excluded, or) matches the claim text and its page title, best first; without it claims are listed by page title, then in page order. status (default ["consensus", "contested"]; add "superseded" to see replaced advice), tags (claims carrying any of them, e.g. ["cost"]), documentId (claims citing that document, from documents_list) and pageId narrow it. Each hit: pageId, title, kind, anchor (claim-N), link ([[Title#claim-N]], ready to cite in a skill line or another page), text (the claim without its fields and citations), status, applies, checked, tags, docIds (documents it cites), sources (distinct documents plus recording citations) and rank (null without query). Paged: limit (default 20, max 100), offset; nextOffset null when there are no more. Read a claim\'s full line, citations included, with wiki_get { pageId, claims: [anchor] }. Read-only.',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input): Promise<{ claims: ClaimHit[]; nextOffset: number | null }> {
    await requireSpace(ctx, input.showId, 'read');
    const status = input.status ?? ['consensus', 'contested'];
    const q = input.query ? sql`websearch_to_tsquery('english', ${input.query})` : null;
    const doc = sql`to_tsvector('english', ${pages.title} || ' ' || ${claims.text})`;
    const rank: SQL<number> | SQL<null> = q
      ? sql<number>`ts_rank(${doc}, ${q}, 1)`
      : sql<null>`null`;
    const where = and(
      eq(pages.showId, input.showId),
      isNull(pages.deletedAt),
      inArray(claims.status, status),
      q ? sql`${doc} @@ ${q}` : undefined,
      input.tags
        ? sql`${claims.tags} ?| array[${sql.join(
            input.tags.map((t) => sql`${t.toLowerCase()}`),
            sql`, `,
          )}]::text[]`
        : undefined,
      input.documentId
        ? sql`${claims.docIds} @> ${JSON.stringify([input.documentId])}::jsonb`
        : undefined,
      input.pageId ? eq(pages.id, input.pageId) : undefined,
    );
    const rows = await ctx.db
      .select({
        pageId: pages.id,
        title: pages.title,
        kind: pages.kind,
        anchor: claims.anchor,
        text: claims.text,
        status: claims.status,
        applies: claims.applies,
        checked: claims.checked,
        tags: claims.tags,
        docIds: claims.docIds,
        sourceCites: claims.sourceCites,
        rank,
      })
      .from(claims)
      .innerJoin(pages, eq(pages.id, claims.pageId))
      .where(where)
      .orderBy(
        ...(q ? [sql`${rank} desc`] : []),
        asc(pages.title),
        asc(claims.ord),
        asc(claims.anchor),
        asc(pages.id),
      )
      .limit(input.limit + 1)
      .offset(input.offset);
    const more = rows.length > input.limit;
    return {
      claims: rows.slice(0, input.limit).map(({ sourceCites, rank: r, ...c }) => ({
        ...c,
        link: `[[${c.title}#${c.anchor}]]`,
        sources: c.docIds.length + sourceCites,
        rank: r === null ? null : Number(r),
      })),
      nextOffset: more ? input.offset + input.limit : null,
    };
  },
});

defineOp({
  name: 'wiki.recordGate',
  description:
    'Record the result of an agent-side check of a skill or agent page (pageId from wiki_list / wiki_get): gate "evals" (the page\'s ## Evals cases run with claude plugin eval), "trigger" (the description makes Claude pick the skill up when it should, and not otherwise), "security" (the review checklist from the wiki\'s risk pages: untrusted input reaching tools, secrets, permissions, exfiltration, pinned dependencies) or "validation" (the plugin validator on the exported tree); result pass, pass_with_notes or fail; runId names your run so it can be traced; revision is the page revision you checked (default its current one: wiki_get revision). A result counts for export only while it is current: it checked the page\'s current revision and is newer than every claim the page cites (editing the page or a cited claim makes it stale: run it again). details: what you ran and found (shown to the person approving). Writes one row, undoable from the change log. Returns the record with `current`.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, input): Promise<GateRecord> {
    const page = await loadPage(ctx, input.pageId, 'write');
    skillPage(page.kind);
    const [row0] = await ctx.db
      .select({ recent: count() })
      .from(gates)
      .where(and(eq(gates.pageId, page.id), gt(gates.createdAt, sql`now() - interval '1 hour'`)));
    const recent = row0?.recent ?? 0;
    if (recent >= GATE_RECORDS_PER_HOUR)
      throw conflict(
        `This page already has ${recent} gate results in the last hour (at most ${GATE_RECORDS_PER_HOUR}): wait before recording more.`,
      );
    const revision = input.revision ?? page.revision;
    if (revision > page.revision)
      throw badRequest(
        `The page is at revision ${page.revision}; there is no revision ${revision}.`,
      );
    const [row] = await ctx.db
      .insert(gates)
      .values({
        id: newId('wgr'),
        pageId: page.id,
        gate: input.gate,
        result: input.result,
        revision,
        runId: input.runId,
        details: input.details ?? '',
        createdBy: ctx.actor.user.id,
        via: ctx.actor.via,
      })
      .returning();
    await ctx.record({
      entity: 'wiki_gate_result',
      entityId: row!.id,
      kind: 'create',
      summary: `Recorded ${input.gate} ${input.result} for “${page.title}”`,
      showId: page.showId,
      teamId: page.teamId,
      before: null,
      after: snapshot(row),
    });
    const layer = await layerOf(ctx.db, page);
    const report = await skillReport(
      ctx.db,
      page.showId,
      page,
      await wikiNames(ctx.db, layer, false, ctx),
    );
    return {
      id: row!.id,
      pageId: page.id,
      gate: row!.gate,
      result: row!.result,
      revision,
      runId: row!.runId,
      createdAt: row!.createdAt.toISOString(),
      current: isCurrent(row!, page, report.cited),
    };
  },
});

defineOp({
  name: 'wiki.approve',
  description:
    "Approve a skill or agent page revision for export (web only; needs manage access to the space). The revision must be the page's current one; export ships it while it stays current. Undoable from the change log.",
  kind: 'write',
  surfaces: ['web'],
  async run(ctx, input) {
    const page = await loadPage(ctx, input.pageId, 'read');
    if (!page.showId) throw badRequest('Team pages are not exported.');
    await requireSpace(ctx, page.showId, 'manage');
    skillPage(page.kind);
    if (input.revision !== page.revision)
      throw conflict(
        `The page is now at revision ${page.revision}: review that revision and approve it.`,
      );
    // Approving a revision again is allowed (after a cited claim or source changed): a new row.
    const [row] = await ctx.db
      .insert(approvals)
      .values({
        id: newId('wap'),
        pageId: page.id,
        revision: input.revision,
        approvedBy: ctx.actor.user.id,
        note: input.note ?? '',
      })
      .returning();
    await ctx.record({
      entity: 'wiki_approval',
      entityId: row!.id,
      kind: 'create',
      summary: `Approved revision ${input.revision} of “${page.title}”`,
      showId: page.showId,
      teamId: page.teamId,
      before: null,
      after: snapshot(row),
    });
    return { pageId: page.id, revision: row!.revision, approvedAt: row!.createdAt.toISOString() };
  },
});

defineOp({
  name: 'knowledge.export',
  description:
    "Export a space's approved skill and agent pages as a Claude Code plugin release (web only; needs manage access). Every page approved at its current revision ships, after the app-side checks (traceability to claims, version pinning, least-privilege tools, quote length, cost notes) and with current passing results of the agent-side gates (evals, trigger, security, validation — wiki_recordGate); one failing page blocks the release (ok false, nothing pushed). Pages never approved are listed (ships false) and left out. A page approved earlier but edited since (or failing a gate) blocks the whole release, the safe default; to ship without it on purpose, pass its id in exclude (the report lists what was excluded). dryRun reports the tree and every issue without pushing. Otherwise a job pushes the branch release/<version> and tag v<version> to the space's repository (never the default branch, never a force-push); wait for it with jobs_list. Files: .claude-plugin/plugin.json (with license and author when the space sets them), skills/<name>/SKILL.md (+ EVALS.md, SECURITY.md), agents/<name>.md (+ docs/agents/<name>/EVALS.md, SECURITY.md), SOURCES.md (each cited claim with its documents), README.md (the skills and agents with their descriptions, install steps, how it was built, the license) and LICENSE (the full license text, only when the space sets a license).",
  kind: 'write',
  surfaces: ['web'],
  async run(ctx, input): Promise<ExportResult> {
    const { teamId } = await requireSpace(ctx, input.showId, 'manage');
    const host = knowledgeHost();
    const space = await host.space(ctx, input.showId);
    if (!space) throw notFound('Space');
    const byName = await wikiNames(ctx.db, { showId: input.showId, teamId }, false, ctx);
    const exclude = new Set(input.exclude ?? []);
    const tree = await buildExport(ctx.db, space, input.version, byName, exclude);
    let jobId: string | null = null;
    if (!input.dryRun && tree.ok) {
      if (!host.enqueueExport || !host.pushExport)
        throw unavailable('Export is not set up for this space (no repository configured).');
      jobId = await host.enqueueExport(ctx.db, {
        spaceId: input.showId,
        teamId,
        version: input.version,
        actorId: ctx.actor.user.id,
        files: tree.files,
      });
    }
    return {
      version: input.version,
      dryRun: input.dryRun,
      ok: tree.ok,
      pages: tree.pages,
      excluded: tree.pages.filter((p) => p.excluded).map((p) => p.pageId),
      files: tree.files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content) })),
      jobId,
    };
  },
});

/**
 * The export job (the variant's worker runs it for the job knowledge.export queued): push the
 * tree checked when the op ran. Returns where it went.
 */
export async function runKnowledgeExport(job: ExportJob): Promise<ExportPushResult> {
  const host = knowledgeHost();
  if (!host.pushExport) throw unavailable('Export is not set up (no pushExport).');
  return host.pushExport(job.spaceId, {
    version: job.version,
    files: job.files,
    message: `Release ${job.version}`,
  });
}

/** Undo of gate results and approvals (the variant registers them with registerChangeEntity). */
export const wikiGateResultChangeEntity = { table: gates } as const;
/**
 * Approvals are a person's decision: an agent can neither approve (wiki.approve is web only) nor
 * undo or redo one through the change log.
 */
export const wikiApprovalChangeEntity = {
  table: approvals,
  async beforeRevert(ctx: Ctx) {
    if (ctx.actor.via === 'mcp')
      throw forbidden('Approvals are made and undone by a person in the web app.');
  },
} as const;

/** Gate states of a page, for a variant's approval screen. */
export { gateStates };
