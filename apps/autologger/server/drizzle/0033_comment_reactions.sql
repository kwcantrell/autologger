CREATE TABLE "text_vectors" (
	"hash" text PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"embedding" halfvec(2560) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "youtube_comments" ADD COLUMN "reaction" text;