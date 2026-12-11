CREATE TABLE "transcripts"."speaker_voiceprints" (
	"id" text PRIMARY KEY NOT NULL,
	"speaker_id" text NOT NULL,
	"embedding" text NOT NULL,
	"model" text,
	"source_session_id" text NOT NULL,
	"run_id" text,
	"cluster" integer,
	"consented_by" text,
	"consented_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transcripts"."stt_runs" ADD COLUMN "speaker_model" text;--> statement-breakpoint
ALTER TABLE "transcripts"."speaker_voiceprints" ADD CONSTRAINT "speaker_voiceprints_speaker_id_speakers_id_fk" FOREIGN KEY ("speaker_id") REFERENCES "transcripts"."speakers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."speaker_voiceprints" ADD CONSTRAINT "speaker_voiceprints_run_id_stt_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "transcripts"."stt_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts"."speaker_voiceprints" ADD CONSTRAINT "speaker_voiceprints_consented_by_users_id_fk" FOREIGN KEY ("consented_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "speaker_voiceprints_speaker" ON "transcripts"."speaker_voiceprints" USING btree ("speaker_id");--> statement-breakpoint
CREATE UNIQUE INDEX "speaker_voiceprints_run_cluster" ON "transcripts"."speaker_voiceprints" USING btree ("speaker_id","run_id","cluster");