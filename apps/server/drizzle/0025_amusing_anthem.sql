CREATE TABLE "youtube_comment_fetches" (
	"session_id" text PRIMARY KEY NOT NULL,
	"video_comment_count" integer,
	"stored_count" integer NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "youtube_comment_fetches" ADD CONSTRAINT "youtube_comment_fetches_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;