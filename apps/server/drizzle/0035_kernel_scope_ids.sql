CREATE SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "changes" DROP CONSTRAINT "changes_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "changes" DROP CONSTRAINT "changes_show_id_shows_id_fk";
--> statement-breakpoint
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_show_id_shows_id_fk";
