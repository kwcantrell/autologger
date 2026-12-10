CREATE TABLE "transcript_windows" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"text" text NOT NULL,
	"hash" text NOT NULL,
	"model" text NOT NULL,
	"embedding" halfvec(2560) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "youtube_comment_vectors" (
	"comment_row_id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"model" text NOT NULL,
	"embedding" halfvec(2560) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "youtube_comment_anchors" ADD COLUMN "source" text DEFAULT 'timestamp' NOT NULL;--> statement-breakpoint
ALTER TABLE "youtube_comment_anchors" ADD COLUMN "score" real;--> statement-breakpoint
ALTER TABLE "transcript_windows" ADD CONSTRAINT "transcript_windows_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_comment_vectors" ADD CONSTRAINT "youtube_comment_vectors_comment_row_id_youtube_comments_id_fk" FOREIGN KEY ("comment_row_id") REFERENCES "public"."youtube_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_comment_vectors" ADD CONSTRAINT "youtube_comment_vectors_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transcript_windows_session" ON "transcript_windows" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "transcript_windows_embedding" ON "transcript_windows" USING hnsw ("embedding" halfvec_cosine_ops);--> statement-breakpoint
CREATE INDEX "youtube_comment_vectors_session" ON "youtube_comment_vectors" USING btree ("session_id");