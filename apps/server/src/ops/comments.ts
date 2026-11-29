// YouTube comments of a session's video, stored by the worker's youtube_comments job
// (media.importComments). Read-only source data for agents: clippable moments (timestamped
// comments, hotspots) and running bits (references that recur across a show).

import type { CommentHotspot, YoutubeComment } from '@autologger/contract';
import { type SQL, sql } from 'drizzle-orm';
import { requireSession, requireShow } from '../core/authz.ts';
import { defineOp } from '../core/op.ts';
import {
  HOTSPOT_COMMENT_WEIGHT,
  HOTSPOT_MAX_STAMPS,
  HOTSPOT_WINDOW_SEC,
  hotspots,
} from '../media/comments.ts';

defineOp({
  name: 'comments.list',
  description: `YouTube comments of a session's video (sessionId) or of every session of a show (showId), fetched by media_importComments (empty until then; check jobs_list kinds ["youtube_comments"]). Use them as audience signal to find clippable moments and running bits; they are not transcript text, so confirm a moment against transcript_text before citing it. Each comment: id (YouTube's), sessionId (and sessionTitle with showId), parentId (null for top-level; replies follow YouTube's top replies, at most 5 per thread), text, likes, pinned, hearted (by the channel), byUploader (and uploaderName, the only commenter name stored), postedAt (approximate) and anchors: the video timestamps written in the text as [{startSec, endSec}] in session seconds (video time is session time; endSec is set for a written range like "12:34-13:10"). Filters: query (full-text, websearch syntax, e.g. "fish segment" or "\\"bring back\\""), timestamped (only comments with anchors), minLikes, fromChannel (pinned, hearted or by the uploader), replies: false (top-level only), fromSec/toSec (only comments with an anchor in [fromSec, toSec)). Order: with sessionId YouTube's top order; with showId most likes first. groupBy "hotspot" returns {total, hotspots} instead of comments: moments many comments point at, from the anchors of the matching comments — each hotspot starts at a timestamp and takes every timestamp up to ${HOTSPOT_WINDOW_SEC} s later, with startSec/endSec (session seconds), comments (distinct comments), likes, score (likes + ${HOTSPOT_COMMENT_WEIGHT} per comment) and top (up to 3 most-liked comments {id, text, likes, atSec}), best score first; per session, also with showId. Comments with more than ${HOTSPOT_MAX_STAMPS} timestamps are timestamp lists (chapter outlines), not votes, and are left out of hotspots (they are still listed without groupBy). For running bits, search the show's comments with query for a recurring name or phrase (or search with kinds ["comment"]) and compare sessions. limit defaults to 100 (max 1000); total is the number of matching comments (or hotspots), so page with offset.`,
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(
    ctx,
    {
      sessionId,
      showId,
      query,
      timestamped,
      minLikes,
      fromChannel,
      replies,
      fromSec,
      toSec,
      groupBy,
      limit,
      offset,
    },
  ) {
    if (sessionId) await requireSession(ctx, sessionId, 'read');
    else await requireShow(ctx, showId!, 'read');

    const anchorRange = (a: string): SQL => {
      const t = sql.raw(a);
      return sql`${fromSec !== undefined ? sql`and ${t}.start_sec >= ${fromSec}` : sql``}
        ${toSec !== undefined ? sql`and ${t}.start_sec < ${toSec}` : sql``}`;
    };
    const ranged = fromSec !== undefined || toSec !== undefined;
    const where = sql.join(
      [
        sessionId ? sql`c.session_id = ${sessionId}` : sql`s.show_id = ${showId!}`,
        query ? sql`c.search @@ websearch_to_tsquery('english', ${query})` : null,
        minLikes !== undefined ? sql`c.like_count >= ${minLikes}` : null,
        fromChannel ? sql`(c.pinned or c.hearted or c.by_uploader)` : null,
        replies ? null : sql`c.parent_id is null`,
        timestamped || ranged
          ? sql`exists (select 1 from youtube_comment_anchors a
              where a.comment_row_id = c.id ${anchorRange('a')})`
          : null,
      ].filter((x): x is SQL => x !== null),
      sql` and `,
    );
    const titleOf = (r: { session_title: string }) =>
      showId ? { sessionTitle: r.session_title } : {};

    if (groupBy === 'hotspot') {
      const rows = await ctx.db.execute<{
        session_id: string;
        session_title: string;
        comment_id: string;
        text: string;
        like_count: number;
        start_sec: number;
        end_sec: number | null;
      }>(sql`select c.session_id, s.title as session_title, c.comment_id, c.text, c.like_count,
          a.start_sec, a.end_sec
        from youtube_comments c
        join sessions s on s.id = c.session_id
        join youtube_comment_anchors a on a.comment_row_id = c.id ${anchorRange('a')}
        where ${where}
          and (select count(*) from youtube_comment_anchors n where n.comment_row_id = c.id)
            <= ${HOTSPOT_MAX_STAMPS}`);
      const titles = new Map(rows.map((r) => [r.session_id, r.session_title]));
      const all = hotspots(
        rows.map((r) => ({
          sessionId: r.session_id,
          commentId: r.comment_id,
          text: r.text,
          likeCount: r.like_count,
          startSec: r.start_sec,
          endSec: r.end_sec,
        })),
      );
      const list: CommentHotspot[] = all.slice(offset, offset + limit).map((h) => ({
        ...h,
        ...(showId ? { sessionTitle: titles.get(h.sessionId) ?? '' } : {}),
      }));
      return { total: all.length, hotspots: list };
    }

    const order = sessionId ? sql`c.ordinal` : sql`c.like_count desc, c.session_id, c.ordinal`;
    const rows = await ctx.db.execute<{
      id: string;
      session_id: string;
      session_title: string;
      comment_id: string;
      parent_id: string | null;
      text: string;
      like_count: number;
      pinned: boolean;
      hearted: boolean;
      by_uploader: boolean;
      uploader_name: string | null;
      posted_at: string | null;
      total: number;
      anchors: { startSec: number; endSec: number | null }[];
    }>(sql`select c.id, c.session_id, s.title as session_title, c.comment_id, c.parent_id, c.text,
        c.like_count, c.pinned, c.hearted, c.by_uploader, c.uploader_name, c.posted_at,
        count(*) over ()::int as total,
        coalesce((select json_agg(json_build_object('startSec', a.start_sec, 'endSec', a.end_sec)
            order by a.start_sec)
          from youtube_comment_anchors a where a.comment_row_id = c.id), '[]'::json) as anchors
      from youtube_comments c
      join sessions s on s.id = c.session_id
      where ${where}
      order by ${order}
      limit ${limit} offset ${offset}`);
    let total = rows[0]?.total;
    if (total === undefined) {
      // Past the last page: count without the window.
      const [r] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n
        from youtube_comments c join sessions s on s.id = c.session_id where ${where}`);
      total = r?.n ?? 0;
    }
    const comments: YoutubeComment[] = rows.map((r) => ({
      id: r.comment_id,
      sessionId: r.session_id,
      ...titleOf(r),
      parentId: r.parent_id,
      text: r.text,
      likes: r.like_count,
      pinned: r.pinned,
      hearted: r.hearted,
      byUploader: r.by_uploader,
      uploaderName: r.uploader_name,
      postedAt: r.posted_at ? new Date(r.posted_at).toISOString() : null,
      anchors: r.anchors,
    }));
    return { total, comments };
  },
});
