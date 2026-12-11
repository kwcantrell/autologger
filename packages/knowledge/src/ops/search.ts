// wiki.search: ranked full-text search over a wiki, by page and by the section of the page that
// matches best. Registered by importing `@nrvo/knowledge/ops/search` — Study does; AutoLogger
// doesn't (its `search` op already covers wiki pages next to transcripts, topics and events).

import { defineOp } from '@nrvo/kernel';
import { and, eq, gte, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { variantDescribed } from '../config.ts';
import { normTitle, plainText, type WikiSearchHit } from '../contract/index.ts';
import { wikiPages as pages } from '../schema.ts';
import { hubCondition, live, requireLayer } from '../wiki.ts';

/** Characters of a section's text ranked and highlighted at most. */
const SECTION_MAX_CHARS = 20_000;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const HUB_LINE = /^\*\*Hub:\*\*\s*\[\[([^[\]|#\n]+)/m;

interface Section {
  /** Headings from the top of the page down to this part ([] before the first heading). */
  trail: string[];
  markdown: string;
}

/** A page body cut at its Markdown headings (not inside code fences), each part with its trail. */
export function pageSections(bodyMd: string): Section[] {
  const out: Section[] = [{ trail: [], markdown: '' }];
  const stack: { level: number; text: string }[] = [];
  let fenced = false;
  for (const line of bodyMd.split('\n')) {
    if (FENCE.test(line)) fenced = !fenced;
    const h = fenced ? null : HEADING.exec(line);
    if (h) {
      const level = h[1]!.length;
      while (stack.length && stack.at(-1)!.level >= level) stack.pop();
      stack.push({ level, text: plainText(h[2]!).trim() });
      out.push({ trail: stack.map((s) => s.text), markdown: '' });
      continue;
    }
    out.at(-1)!.markdown += `${line}\n`;
  }
  return out.filter((s) => s.trail.length || s.markdown.trim());
}

variantDescribed(
  defineOp({
    name: 'wiki.search',
    description:
      "Ranked full-text search over a wiki: a show's (showId; its team's shared wiki is searched too unless includeTeam is false) or the team's shared wiki (teamId). English stemming, web search syntax (words ANDed, \"quoted phrases\", -excluded, or). Pages are ranked by relevance (a title or alias match weighs most; long pages don't win just by repeating words), best first. Each hit: pageId, title, kind, showId / teamId (the wiki it is in), section (the headings down to the part of the page that matches best, e.g. \"Claims\"; null before the first heading), snippet (that part as read, links and citations shown as their labels, matches marked «…»), hub (the topic page named on the page's **Hub:** [[…]] line: title and pageId, pageId null when no page has that title; hub null when the page has no such line) and rank. kinds keeps pages of those kinds; hub (a topic hub's title, alias or pageId) keeps the pages whose **Hub:** line names it; updatedSince (ISO date or date-time) keeps pages changed at or after it. Paged: limit (default 10, max 50) and offset; nextOffset is null when there are no more. Read a page with wiki_get; for an exact line to patch use wiki_list find.",
    kind: 'read',
    surfaces: ['web', 'mcp'],
    async run(
      ctx,
      {
        showId,
        teamId,
        query,
        kinds,
        hub,
        updatedSince,
        includeTeam = true,
        limit = 10,
        offset = 0,
      },
    ) {
      const layer = await requireLayer(ctx, { showId, teamId }, 'read');
      const byHub = hub ? await hubCondition(ctx, layer, hub) : undefined;
      const teamPages = and(isNull(pages.showId), eq(pages.teamId, layer.teamId));
      const scope: SQL | undefined = layer.showId
        ? includeTeam
          ? or(eq(pages.showId, layer.showId), teamPages)
          : eq(pages.showId, layer.showId)
        : teamPages;
      const q = sql`websearch_to_tsquery('english', ${query})`;
      // Title and aliases weigh most. Aliases are not in the indexed `search` vector, so a page
      // found only by an alias is matched on this vector (a space's wiki is small).
      const head = sql`setweight(to_tsvector('english', ${pages.title} || ' ' || coalesce((select string_agg(a, ' ') from jsonb_array_elements_text(${pages.aliases}) a), '')), 'A')`;
      const rank = sql<number>`ts_rank(${head} || to_tsvector('english', ${pages.bodyMd}), ${q}, 1)`;
      const rows = await ctx.db
        .select({
          id: pages.id,
          title: pages.title,
          kind: pages.kind,
          showId: pages.showId,
          teamId: pages.teamId,
          bodyMd: pages.bodyMd,
          rank,
        })
        .from(pages)
        .where(
          and(
            live,
            scope,
            kinds ? inArray(pages.kind, kinds as never[]) : undefined,
            byHub,
            updatedSince ? gte(pages.updatedAt, new Date(updatedSince)) : undefined,
            sql`(${pages.search} @@ ${q} or ${head} @@ ${q})`,
          ),
        )
        .orderBy(sql`${rank} desc`, pages.id)
        .limit(limit + 1)
        .offset(offset);
      const more = rows.length > limit;
      const page = rows.slice(0, limit);
      if (!page.length) return { hits: [], nextOffset: null };

      // The best section of each page, ranked and highlighted by Postgres in one query.
      const sections = page.map((p) => pageSections(p.bodyMd));
      const docs = sections.flatMap((list, p) =>
        list.map((s, i) => ({
          p,
          s: i,
          t: `${s.trail.join(' ')}\n${plainText(s.markdown)}`.slice(0, SECTION_MAX_CHARS),
        })),
      );
      const best = new Map<number, { s: number; snippet: string }>();
      // Each section's vector is built once; only the best section per page is highlighted.
      const ranked = await ctx.db.execute<{ p: number; s: number; snippet: string }>(sql`
        with v as (
          select x.p, x.s, x.t, to_tsvector('english', x.t) as tv
          from jsonb_to_recordset(${JSON.stringify(docs)}::jsonb) as x(p int, s int, t text)
        ), best as (
          select distinct on (v.p) v.p, v.s, v.t from v
          where v.tv @@ ${q}
          order by v.p, ts_rank(v.tv, ${q}, 1) desc, v.s
        )
        select best.p, best.s,
          ts_headline('english', best.t, ${q}, 'StartSel=«,StopSel=»,MaxWords=30,MinWords=10,MaxFragments=1') as snippet
        from best`);
      for (const r of ranked) best.set(Number(r.p), { s: Number(r.s), snippet: r.snippet });

      // Hubs named on the pages' **Hub:** lines, resolved in the hit's own wiki, then the team's
      // (whatever includeTeam says: it is only a link).
      const hubTitles = page.map((p) => HUB_LINE.exec(p.bodyMd)?.[1]?.trim() ?? null);
      const norms = [...new Set(hubTitles.flatMap((t) => (t ? [normTitle(t)] : [])))];
      const hubScope = layer.showId ? or(eq(pages.showId, layer.showId), teamPages) : teamPages;
      const hubRows = norms.length
        ? await ctx.db
            .select({ id: pages.id, titleNorm: pages.titleNorm, showId: pages.showId })
            .from(pages)
            .where(and(live, hubScope, inArray(pages.titleNorm, norms)))
        : [];
      const hubOf = (title: string, inShow: string | null) => {
        const n = normTitle(title);
        // A space page's own wiki first, then the team's.
        const hit =
          hubRows.find((h) => h.titleNorm === n && h.showId === inShow) ??
          hubRows.find((h) => h.titleNorm === n && h.showId === null);
        return { title, pageId: hit?.id ?? null };
      };

      const hits: WikiSearchHit[] = page.map((p, i) => {
        const b = best.get(i);
        const sec = b ? sections[i]![b.s] : undefined;
        const hub = hubTitles[i];
        return {
          pageId: p.id,
          title: p.title,
          kind: p.kind,
          showId: p.showId,
          teamId: p.showId ? null : p.teamId,
          section: sec?.trail.length ? sec.trail.join(' > ') : null,
          snippet: b?.snippet ?? plainText(p.bodyMd).replace(/\s+/g, ' ').trim().slice(0, 200),
          hub: hub ? hubOf(hub, p.showId) : null,
          rank: Number(p.rank),
        };
      });
      return { hits, nextOffset: more ? offset + limit : null };
    },
  }),
);
