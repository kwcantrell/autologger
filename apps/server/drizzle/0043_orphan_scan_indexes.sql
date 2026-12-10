CREATE INDEX "stt_runs_recording" ON "transcripts"."stt_runs" USING btree ("audio_segment_id");--> statement-breakpoint
CREATE INDEX "transcript_segments_recording" ON "transcripts"."transcript_segments" USING btree ("audio_segment_id");--> statement-breakpoint
CREATE INDEX "transcript_turns_recording" ON "transcripts"."transcript_turns" USING btree ("audio_segment_id");--> statement-breakpoint
CREATE INDEX "wiki_pages_show" ON "knowledge"."wiki_pages" USING btree ("show_id");--> statement-breakpoint
CREATE INDEX "wiki_pages_session" ON "knowledge"."wiki_pages" USING btree ("session_id");