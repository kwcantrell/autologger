CREATE SCHEMA "media";
--> statement-breakpoint
CREATE SCHEMA "transcripts";
--> statement-breakpoint
CREATE TABLE "media"."audio_segments" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"start_sec" double precision DEFAULT 0 NOT NULL,
	"duration_sec" double precision,
	"mime_type" text NOT NULL,
	"origin" text NOT NULL,
	"file_name" text,
	"source_url" text,
	"source_private" boolean DEFAULT false NOT NULL,
	"object_key" text NOT NULL,
	"peaks_key" text,
	"size_bytes" bigint,
	"status" text DEFAULT 'uploading' NOT NULL,
	"error" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media"."compilations" (
	"id" text PRIMARY KEY NOT NULL,
	"show_id" text NOT NULL,
	"title" text NOT NULL,
	"clips" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" text,
	"error" text,
	"build_locally" boolean DEFAULT false NOT NULL,
	"object_key" text,
	"duration_sec" double precision NOT NULL,
	"size_bytes" bigint,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media"."team_youtube_cookies" (
	"team_id" text PRIMARY KEY NOT NULL,
	"cookies" text NOT NULL,
	"expires_at" timestamp with time zone,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_failed_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "media"."youtube_comment_anchors" (
	"id" text PRIMARY KEY NOT NULL,
	"comment_row_id" text NOT NULL,
	"session_id" text NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision,
	"source" text DEFAULT 'timestamp' NOT NULL,
	"score" real
);
--> statement-breakpoint
CREATE TABLE "media"."youtube_comment_fetches" (
	"session_id" text PRIMARY KEY NOT NULL,
	"video_comment_count" integer,
	"stored_count" integer NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media"."youtube_comment_vectors" (
	"comment_row_id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"model" text NOT NULL,
	"embedding" halfvec(2560) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media"."youtube_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"comment_id" text NOT NULL,
	"parent_id" text,
	"ordinal" integer NOT NULL,
	"text" text NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"hearted" boolean DEFAULT false NOT NULL,
	"by_uploader" boolean DEFAULT false NOT NULL,
	"uploader_name" text,
	"posted_at" timestamp with time zone,
	"reaction" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(text,''))) STORED
);
--> statement-breakpoint
CREATE TABLE "transcripts"."session_speakers" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"run_id" text NOT NULL,
	"cluster" integer NOT NULL,
	"speaker_id" text,
	"label" text,
	"source" text DEFAULT 'confirmed' NOT NULL,
	"score" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transcripts"."speakers" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"name" text NOT NULL,
	"wiki_page_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transcripts"."stt_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"audio_segment_id" text,
	"kind" text NOT NULL,
	"chunk_index" integer,
	"model" text NOT NULL,
	"model_version" text,
	"profile_version" integer,
	"quality" text,
	"status" text DEFAULT 'done' NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"blob_key" text,
	"words" jsonb NOT NULL,
	"speakers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"spans" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stats" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transcripts"."transcript_edits" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"seq" bigserial NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"kind" text NOT NULL,
	"lane" integer DEFAULT 0 NOT NULL,
	"from_text" text DEFAULT '' NOT NULL,
	"to_text" text,
	"from_speaker" text,
	"speaker_id" text,
	"speaker_label" text,
	"status" text DEFAULT 'applied' NOT NULL,
	"created_by" text,
	"via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transcripts"."transcript_migrations" (
	"session_id" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"outcome" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transcripts"."transcript_segments" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"audio_segment_id" text,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"speaker" text DEFAULT '' NOT NULL,
	"text" text NOT NULL,
	"words" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(text,''))) STORED
);
--> statement-breakpoint
CREATE TABLE "transcripts"."transcript_spans" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"run_id" text NOT NULL,
	"kind" text NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"conf" real,
	"value" text,
	"speaker_key" text
);
--> statement-breakpoint
CREATE TABLE "transcripts"."transcript_turns" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"audio_segment_id" text,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"lane" integer DEFAULT 0 NOT NULL,
	"speaker" text DEFAULT '' NOT NULL,
	"speaker_id" text,
	"speaker_key" text DEFAULT '' NOT NULL,
	"text" text NOT NULL,
	"words" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"provisional" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(text,''))) STORED
);
--> statement-breakpoint
CREATE TABLE "study"."recordings" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"url" text,
	"video_id" text,
	"channel_id" text,
	"channel_handle" text,
	"channel_name" text,
	"duration_sec" double precision,
	"published_on" text,
	"status" text NOT NULL,
	"trust" text,
	"note" text,
	"key_terms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposed_by" text,
	"proposed_via" text DEFAULT 'web' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "study"."stt_profiles" (
	"profile_id" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"hash" text NOT NULL,
	"terms" integer NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media"."audio_segments" ADD CONSTRAINT "audio_segments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media"."compilations" ADD CONSTRAINT "compilations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media"."team_youtube_cookies" ADD CONSTRAINT "team_youtube_cookies_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media"."team_youtube_cookies" ADD CONSTRAINT "team_youtube_cookies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media"."youtube_comment_anchors" ADD CONSTRAINT "youtube_comment_anchors_comment_row_id_youtube_comments_id_fk" FOREIGN KEY ("comment_row_id") REFERENCES "media"."youtube_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media"."youtube_comment_vectors" ADD CONSTRAINT "youtube_comment_vectors_comment_row_id_youtube_comments_id_fk" FOREIGN KEY ("comment_row_id") REFERENCES "media"."youtube_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."session_speakers" ADD CONSTRAINT "session_speakers_run_id_stt_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "transcripts"."stt_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."session_speakers" ADD CONSTRAINT "session_speakers_speaker_id_speakers_id_fk" FOREIGN KEY ("speaker_id") REFERENCES "transcripts"."speakers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."speakers" ADD CONSTRAINT "speakers_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."speakers" ADD CONSTRAINT "speakers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."stt_runs" ADD CONSTRAINT "stt_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."transcript_edits" ADD CONSTRAINT "transcript_edits_speaker_id_speakers_id_fk" FOREIGN KEY ("speaker_id") REFERENCES "transcripts"."speakers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."transcript_edits" ADD CONSTRAINT "transcript_edits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."transcript_spans" ADD CONSTRAINT "transcript_spans_run_id_stt_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "transcripts"."stt_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."recordings" ADD CONSTRAINT "recordings_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "study"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."recordings" ADD CONSTRAINT "recordings_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."recordings" ADD CONSTRAINT "recordings_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audio_segments_session" ON "media"."audio_segments" USING btree ("session_id","ordinal");--> statement-breakpoint
CREATE INDEX "compilations_show" ON "media"."compilations" USING btree ("show_id","created_at");--> statement-breakpoint
CREATE INDEX "youtube_comment_anchors_session" ON "media"."youtube_comment_anchors" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "youtube_comment_anchors_comment" ON "media"."youtube_comment_anchors" USING btree ("comment_row_id");--> statement-breakpoint
CREATE INDEX "youtube_comment_vectors_session" ON "media"."youtube_comment_vectors" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "youtube_comments_session_comment" ON "media"."youtube_comments" USING btree ("session_id","comment_id");--> statement-breakpoint
CREATE INDEX "youtube_comments_session" ON "media"."youtube_comments" USING btree ("session_id","ordinal");--> statement-breakpoint
CREATE INDEX "youtube_comments_search" ON "media"."youtube_comments" USING gin ("search");--> statement-breakpoint
CREATE UNIQUE INDEX "session_speakers_cluster" ON "transcripts"."session_speakers" USING btree ("run_id","cluster");--> statement-breakpoint
CREATE INDEX "session_speakers_session" ON "transcripts"."session_speakers" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "speakers_team_name" ON "transcripts"."speakers" USING btree ("team_id",lower("name"));--> statement-breakpoint
CREATE INDEX "stt_runs_session" ON "transcripts"."stt_runs" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "stt_runs_recording" ON "transcripts"."stt_runs" USING btree ("audio_segment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stt_runs_active" ON "transcripts"."stt_runs" USING btree ("session_id",coalesce("audio_segment_id", '')) WHERE "transcripts"."stt_runs"."active";--> statement-breakpoint
CREATE INDEX "transcript_edits_session" ON "transcripts"."transcript_edits" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "transcript_session" ON "transcripts"."transcript_segments" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "transcript_segments_recording" ON "transcripts"."transcript_segments" USING btree ("audio_segment_id");--> statement-breakpoint
CREATE INDEX "transcript_search" ON "transcripts"."transcript_segments" USING gin ("search");--> statement-breakpoint
CREATE INDEX "transcript_spans_session" ON "transcripts"."transcript_spans" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "transcript_turns_session" ON "transcripts"."transcript_turns" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "transcript_turns_recording" ON "transcripts"."transcript_turns" USING btree ("audio_segment_id");--> statement-breakpoint
CREATE INDEX "transcript_turns_search" ON "transcripts"."transcript_turns" USING gin ("search");--> statement-breakpoint
CREATE INDEX "recordings_space" ON "study"."recordings" USING btree ("space_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "recordings_space_video" ON "study"."recordings" USING btree ("space_id","video_id");