CREATE TABLE "youtube_comment_anchors" (
	"id" text PRIMARY KEY NOT NULL,
	"comment_row_id" text NOT NULL,
	"session_id" text NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision
);
--> statement-breakpoint
CREATE TABLE "youtube_comments" (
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
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(text,''))) STORED
);
--> statement-breakpoint
ALTER TABLE "youtube_comment_anchors" ADD CONSTRAINT "youtube_comment_anchors_comment_row_id_youtube_comments_id_fk" FOREIGN KEY ("comment_row_id") REFERENCES "public"."youtube_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_comment_anchors" ADD CONSTRAINT "youtube_comment_anchors_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_comments" ADD CONSTRAINT "youtube_comments_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "youtube_comment_anchors_session" ON "youtube_comment_anchors" USING btree ("session_id","start_sec");--> statement-breakpoint
CREATE INDEX "youtube_comment_anchors_comment" ON "youtube_comment_anchors" USING btree ("comment_row_id");--> statement-breakpoint
CREATE UNIQUE INDEX "youtube_comments_session_comment" ON "youtube_comments" USING btree ("session_id","comment_id");--> statement-breakpoint
CREATE INDEX "youtube_comments_session" ON "youtube_comments" USING btree ("session_id","ordinal");--> statement-breakpoint
CREATE INDEX "youtube_comments_search" ON "youtube_comments" USING gin ("search");