CREATE SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."session_speakers" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."speakers" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."stt_runs" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."transcript_edits" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."transcript_migrations" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."transcript_segments" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."transcript_spans" SET SCHEMA "transcripts";
--> statement-breakpoint
ALTER TABLE "public"."transcript_turns" SET SCHEMA "transcripts";
