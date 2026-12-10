CREATE SCHEMA "documents";
--> statement-breakpoint
CREATE TABLE "documents"."doc_sections" (
	"id" text PRIMARY KEY NOT NULL,
	"snapshot_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"path" text NOT NULL,
	"heading" text NOT NULL,
	"level" integer NOT NULL,
	"start" integer NOT NULL,
	"end" integer NOT NULL,
	"page" integer,
	"text" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(heading,'') || ' ' || coalesce(text,''))) STORED
);
--> statement-breakpoint
CREATE TABLE "documents"."doc_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"final_url" text NOT NULL,
	"content_type" text NOT NULL,
	"content_hash" text NOT NULL,
	"etag" text,
	"last_modified" text,
	"object_key" text,
	"size_bytes" bigint NOT NULL,
	"extracted_at" timestamp with time zone,
	"extractor" text,
	"title" text,
	"text" text,
	"licence" text,
	"extract_error" text
);
--> statement-breakpoint
CREATE TABLE "documents"."doc_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"team_id" text NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"trust" text NOT NULL,
	"label" text,
	"notes" text,
	"poll_interval_min" integer DEFAULT 360 NOT NULL,
	"last_polled_at" timestamp with time zone,
	"etag" text,
	"last_modified" text,
	"poll_error" text,
	"approved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents"."documents" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"team_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"authors" text[] DEFAULT '{}'::text[] NOT NULL,
	"published_at" timestamp with time zone,
	"source_id" text,
	"trust" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"note" text,
	"proposed_by" text,
	"proposed_via" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"latest_snapshot_id" text,
	"last_fetched_at" timestamp with time zone,
	"fetch_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents"."feed_items" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"published_at" timestamp with time zone,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"document_id" text
);
--> statement-breakpoint
ALTER TABLE "documents"."doc_sections" ADD CONSTRAINT "doc_sections_snapshot_id_doc_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "documents"."doc_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."doc_snapshots" ADD CONSTRAINT "doc_snapshots_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "documents"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_source_id_doc_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "documents"."doc_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."feed_items" ADD CONSTRAINT "feed_items_source_id_doc_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "documents"."doc_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."feed_items" ADD CONSTRAINT "feed_items_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "documents"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "doc_sections_snapshot_ordinal" ON "documents"."doc_sections" USING btree ("snapshot_id","ordinal");--> statement-breakpoint
CREATE INDEX "doc_sections_search" ON "documents"."doc_sections" USING gin ("search");--> statement-breakpoint
CREATE INDEX "doc_snapshots_document" ON "documents"."doc_snapshots" USING btree ("document_id","fetched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "doc_sources_space_value" ON "documents"."doc_sources" USING btree ("space_id","kind","value");--> statement-breakpoint
CREATE INDEX "doc_sources_poll" ON "documents"."doc_sources" USING btree ("kind","last_polled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_space_url" ON "documents"."documents" USING btree ("space_id","url");--> statement-breakpoint
CREATE INDEX "documents_space_status" ON "documents"."documents" USING btree ("space_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "feed_items_source_url" ON "documents"."feed_items" USING btree ("source_id","url");