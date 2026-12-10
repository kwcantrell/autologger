CREATE SCHEMA "knowledge";
--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP CONSTRAINT "wiki_pages_show_id_shows_id_fk";
--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP CONSTRAINT "wiki_pages_session_id_sessions_id_fk";
