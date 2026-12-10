CREATE TABLE "session_speakers" (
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
CREATE TABLE "speakers" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"name" text NOT NULL,
	"wiki_page_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stt_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"audio_segment_id" text,
	"kind" text NOT NULL,
	"chunk_index" integer,
	"model" text NOT NULL,
	"model_version" text,
	"profile_version" integer,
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
CREATE TABLE "transcript_edits" (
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
CREATE TABLE "transcript_migrations" (
	"session_id" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"outcome" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transcript_spans" (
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
CREATE TABLE "transcript_turns" (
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
ALTER TABLE "session_speakers" ADD CONSTRAINT "session_speakers_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_speakers" ADD CONSTRAINT "session_speakers_run_id_stt_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."stt_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_speakers" ADD CONSTRAINT "session_speakers_speaker_id_speakers_id_fk" FOREIGN KEY ("speaker_id") REFERENCES "public"."speakers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_wiki_page_id_wiki_pages_id_fk" FOREIGN KEY ("wiki_page_id") REFERENCES "public"."wiki_pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stt_runs" ADD CONSTRAINT "stt_runs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stt_runs" ADD CONSTRAINT "stt_runs_audio_segment_id_audio_segments_id_fk" FOREIGN KEY ("audio_segment_id") REFERENCES "public"."audio_segments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stt_runs" ADD CONSTRAINT "stt_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_edits" ADD CONSTRAINT "transcript_edits_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_edits" ADD CONSTRAINT "transcript_edits_speaker_id_speakers_id_fk" FOREIGN KEY ("speaker_id") REFERENCES "public"."speakers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_edits" ADD CONSTRAINT "transcript_edits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_migrations" ADD CONSTRAINT "transcript_migrations_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_spans" ADD CONSTRAINT "transcript_spans_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_spans" ADD CONSTRAINT "transcript_spans_run_id_stt_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."stt_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_turns" ADD CONSTRAINT "transcript_turns_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_turns" ADD CONSTRAINT "transcript_turns_audio_segment_id_audio_segments_id_fk" FOREIGN KEY ("audio_segment_id") REFERENCES "public"."audio_segments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "session_speakers_cluster" ON "session_speakers" USING btree ("run_id","cluster");--> statement-breakpoint
CREATE INDEX "session_speakers_session" ON "session_speakers" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "speakers_team_name" ON "speakers" USING btree ("team_id",lower("name"));--> statement-breakpoint
CREATE INDEX "stt_runs_session" ON "stt_runs" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "stt_runs_active" ON "stt_runs" USING btree ("session_id",coalesce("audio_segment_id", '')) WHERE "stt_runs"."active";--> statement-breakpoint
CREATE INDEX "transcript_edits_session" ON "transcript_edits" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "transcript_spans_session" ON "transcript_spans" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "transcript_turns_session" ON "transcript_turns" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "transcript_turns_search" ON "transcript_turns" USING gin ("search");