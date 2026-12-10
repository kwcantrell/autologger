CREATE TABLE "knowledge"."wiki_approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"page_id" text NOT NULL,
	"revision" integer NOT NULL,
	"approved_by" text,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_claims" (
	"page_id" text NOT NULL,
	"anchor" text NOT NULL,
	"ord" integer NOT NULL,
	"text" text NOT NULL,
	"hash" text NOT NULL,
	"status" text NOT NULL,
	"applies" text DEFAULT '' NOT NULL,
	"checked" text DEFAULT '' NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doc_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_cites" integer DEFAULT 0 NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wiki_claims_page_id_anchor_pk" PRIMARY KEY("page_id","anchor")
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_doc_citations" (
	"from_page_id" text NOT NULL,
	"ord" integer NOT NULL,
	"doc_id" text NOT NULL,
	"selector" jsonb NOT NULL,
	"label" text NOT NULL,
	"snapshot_id" text,
	"section_path" text,
	CONSTRAINT "wiki_doc_citations_from_page_id_ord_pk" PRIMARY KEY("from_page_id","ord")
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_gate_results" (
	"id" text PRIMARY KEY NOT NULL,
	"page_id" text NOT NULL,
	"gate" text NOT NULL,
	"result" text NOT NULL,
	"revision" integer NOT NULL,
	"run_id" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"created_by" text,
	"via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_approvals" ADD CONSTRAINT "wiki_approvals_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_approvals" ADD CONSTRAINT "wiki_approvals_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_claims" ADD CONSTRAINT "wiki_claims_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_doc_citations" ADD CONSTRAINT "wiki_doc_citations_from_page_id_wiki_pages_id_fk" FOREIGN KEY ("from_page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_gate_results" ADD CONSTRAINT "wiki_gate_results_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_gate_results" ADD CONSTRAINT "wiki_gate_results_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_approvals_page_revision" ON "knowledge"."wiki_approvals" USING btree ("page_id","revision");--> statement-breakpoint
CREATE INDEX "wiki_doc_citations_doc" ON "knowledge"."wiki_doc_citations" USING btree ("doc_id");--> statement-breakpoint
CREATE INDEX "wiki_gate_results_page" ON "knowledge"."wiki_gate_results" USING btree ("page_id","gate","created_at");