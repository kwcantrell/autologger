ALTER TABLE "audio_segments" DROP CONSTRAINT "audio_segments_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "compilations" DROP CONSTRAINT "compilations_show_id_shows_id_fk";
--> statement-breakpoint
ALTER TABLE "youtube_comment_anchors" DROP CONSTRAINT "youtube_comment_anchors_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "youtube_comment_fetches" DROP CONSTRAINT "youtube_comment_fetches_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "youtube_comment_vectors" DROP CONSTRAINT "youtube_comment_vectors_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "youtube_comments" DROP CONSTRAINT "youtube_comments_session_id_sessions_id_fk";
