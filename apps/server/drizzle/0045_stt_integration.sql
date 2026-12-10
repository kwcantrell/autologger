CREATE TABLE "stt_profiles" (
	"team_id" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"hash" text NOT NULL,
	"terms" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "transcription_engine" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "transcription_quality" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "transcription_style" text;--> statement-breakpoint
ALTER TABLE "shows" ADD COLUMN "transcription_engine" text DEFAULT 'deepgram' NOT NULL;--> statement-breakpoint
ALTER TABLE "shows" ADD COLUMN "transcription_quality" text DEFAULT 'fast' NOT NULL;--> statement-breakpoint
ALTER TABLE "shows" ADD COLUMN "transcription_style" text;--> statement-breakpoint
ALTER TABLE "shows" ADD COLUMN "accurate_rerun" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transcripts"."stt_runs" ADD COLUMN "quality" text;--> statement-breakpoint
ALTER TABLE "stt_profiles" ADD CONSTRAINT "stt_profiles_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;