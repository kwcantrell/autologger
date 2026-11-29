CREATE TABLE "wiki_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"object_key" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "wiki_uploads_expires" ON "wiki_uploads" USING btree ("expires_at");