-- Custom SQL migration file, put your code below! --
-- 0004 re-created the generated `search` column, which dropped its GIN index: create it again.
CREATE INDEX IF NOT EXISTS "doc_sections_search" ON "documents"."doc_sections" USING gin ("search");--> statement-breakpoint
-- Search context for sections extracted before: the document title, and the heading trail from
-- the numbered paths ("2.1" sits under "2"). One pass with hash joins (each section's path
-- prefixes joined to the sections at those paths), so it stays linear in the table's size.
-- Idempotent (only rows not filled yet).
WITH pre AS (
  SELECT s."id", s."snapshot_id", g.i,
         array_to_string((string_to_array(s."path", '.'))[1:g.i], '.') AS ap
  FROM "documents"."doc_sections" s
  CROSS JOIN LATERAL unnest(string_to_array(s."path", '.')) WITH ORDINALITY AS g(part, i)
  WHERE s."heading_path" IS NULL AND g.i < cardinality(string_to_array(s."path", '.'))
), trail AS (
  SELECT pre."id", string_agg(a."heading", ' > ' ORDER BY pre.i) AS t
  FROM pre
  JOIN "documents"."doc_sections" a ON a."snapshot_id" = pre."snapshot_id" AND a."path" = pre.ap
  GROUP BY pre."id"
), ctx AS (
  SELECT s."id", concat_ws(' > ', trail.t, s."heading") AS hp, coalesce(sn."title", d."title") AS dt
  FROM "documents"."doc_sections" s
  JOIN "documents"."doc_snapshots" sn ON sn."id" = s."snapshot_id"
  JOIN "documents"."documents" d ON d."id" = sn."document_id"
  LEFT JOIN trail ON trail."id" = s."id"
  WHERE s."heading_path" IS NULL
)
UPDATE "documents"."doc_sections" s
SET "heading_path" = ctx.hp, "doc_title" = ctx.dt
FROM ctx
WHERE ctx."id" = s."id";
