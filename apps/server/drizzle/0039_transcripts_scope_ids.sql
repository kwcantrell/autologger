ALTER TABLE "session_speakers" DROP CONSTRAINT "session_speakers_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "speakers" DROP CONSTRAINT "speakers_wiki_page_id_wiki_pages_id_fk";
--> statement-breakpoint
ALTER TABLE "stt_runs" DROP CONSTRAINT "stt_runs_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "stt_runs" DROP CONSTRAINT "stt_runs_audio_segment_id_audio_segments_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_edits" DROP CONSTRAINT "transcript_edits_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_migrations" DROP CONSTRAINT "transcript_migrations_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_segments" DROP CONSTRAINT "transcript_segments_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_segments" DROP CONSTRAINT "transcript_segments_audio_segment_id_audio_segments_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_spans" DROP CONSTRAINT "transcript_spans_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_turns" DROP CONSTRAINT "transcript_turns_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_turns" DROP CONSTRAINT "transcript_turns_audio_segment_id_audio_segments_id_fk";
