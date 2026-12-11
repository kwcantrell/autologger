ALTER TABLE "session_embeddings" ADD COLUMN "context_key" text;--> statement-breakpoint
ALTER TABLE "session_embeddings" ADD COLUMN "speaker_ids" text[];