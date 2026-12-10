CREATE TABLE "session_embeddings" (
	"session_id" text PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"transcript_at" timestamp with time zone,
	"comments_at" timestamp with time zone,
	"windows" integer DEFAULT 0 NOT NULL,
	"comments" integer DEFAULT 0 NOT NULL,
	"matched" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session_embeddings" ADD CONSTRAINT "session_embeddings_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;