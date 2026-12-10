ALTER TABLE "documents"."documents" ADD COLUMN "triage_note" text;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD COLUMN "triage_topic" text;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD COLUMN "triaged_by" text;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD COLUMN "triaged_at" timestamp with time zone;