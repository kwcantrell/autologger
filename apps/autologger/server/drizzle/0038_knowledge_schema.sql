ALTER TABLE "wiki_citations" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "wiki_links" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "wiki_pages" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "wiki_revisions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "wiki_uploads" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_citations" SET SCHEMA "knowledge";
--> statement-breakpoint
ALTER TABLE "public"."wiki_links" SET SCHEMA "knowledge";
--> statement-breakpoint
ALTER TABLE "public"."wiki_pages" SET SCHEMA "knowledge";
--> statement-breakpoint
ALTER TABLE "public"."wiki_revisions" SET SCHEMA "knowledge";
--> statement-breakpoint
ALTER TABLE "public"."wiki_uploads" SET SCHEMA "knowledge";
--> statement-breakpoint
ALTER TABLE "speakers" DROP CONSTRAINT "speakers_wiki_page_id_wiki_pages_id_fk";
--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_wiki_page_id_wiki_pages_id_fk" FOREIGN KEY ("wiki_page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE set null ON UPDATE no action;