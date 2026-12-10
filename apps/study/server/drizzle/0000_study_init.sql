CREATE SCHEMA "kernel";
--> statement-breakpoint
CREATE SCHEMA "knowledge";
--> statement-breakpoint
CREATE SCHEMA "study";
--> statement-breakpoint
CREATE TABLE "kernel"."api_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"client_id" text,
	"grant_id" text,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "kernel"."auth_sessions" (
	"id_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "kernel"."changes" (
	"id" text PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" text,
	"via" text NOT NULL,
	"client_name" text,
	"token_id" text,
	"op" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"session_id" text,
	"show_id" text,
	"team_id" text,
	"before" jsonb,
	"after" jsonb,
	"reverted_at" timestamp with time zone,
	"revert_of" text,
	"group_id" text,
	CONSTRAINT "changes_scope" CHECK (show_id is not null or team_id is not null)
);
--> statement-breakpoint
CREATE TABLE "kernel"."jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"session_id" text,
	"show_id" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_id" text,
	"error" text,
	"progress" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kernel"."oauth_clients" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kernel"."oauth_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"resource" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "kernel"."oauth_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"state" text,
	"scope" text DEFAULT '' NOT NULL,
	"resource" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kernel"."team_invites" (
	"team_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"invited_by" text,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_invites_team_id_email_pk" PRIMARY KEY("team_id","email")
);
--> statement-breakpoint
CREATE TABLE "kernel"."team_members" (
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_members_team_id_user_id_pk" PRIMARY KEY("team_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "kernel"."teams" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kernel"."text_vectors" (
	"hash" text PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"embedding" halfvec(2560) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kernel"."users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"google_sub" text,
	"name" text DEFAULT '' NOT NULL,
	"picture_url" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"is_superadmin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_google_sub_unique" UNIQUE("google_sub")
);
--> statement-breakpoint
CREATE TABLE "kernel"."workers" (
	"id" text PRIMARY KEY NOT NULL,
	"concurrency" integer NOT NULL,
	"kind_concurrency" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"page_id" text NOT NULL,
	"revision" integer NOT NULL,
	"approved_by" text,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_citations" (
	"from_page_id" text NOT NULL,
	"ord" integer NOT NULL,
	"session_id" text NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision,
	"label" text NOT NULL,
	CONSTRAINT "wiki_citations_from_page_id_ord_pk" PRIMARY KEY("from_page_id","ord")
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
CREATE TABLE "knowledge"."wiki_links" (
	"from_page_id" text NOT NULL,
	"target_norm" text NOT NULL,
	"target" text NOT NULL,
	"ord" integer NOT NULL,
	CONSTRAINT "wiki_links_from_page_id_target_norm_pk" PRIMARY KEY("from_page_id","target_norm")
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_pages" (
	"id" text PRIMARY KEY NOT NULL,
	"show_id" text,
	"team_id" text,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"title_norm" text NOT NULL,
	"body_md" text DEFAULT '' NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"session_id" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(body_md,''))) STORED,
	CONSTRAINT "wiki_pages_layer" CHECK ((show_id is null) <> (team_id is null))
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_revisions" (
	"page_id" text NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"body_md" text NOT NULL,
	"aliases" jsonb NOT NULL,
	"author_id" text,
	"via" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wiki_revisions_page_id_revision_pk" PRIMARY KEY("page_id","revision")
);
--> statement-breakpoint
CREATE TABLE "knowledge"."wiki_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"object_key" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "study"."personal_teams" (
	"user_id" text NOT NULL,
	"team_id" text NOT NULL,
	CONSTRAINT "personal_teams_user_id_pk" PRIMARY KEY("user_id")
);
--> statement-breakpoint
CREATE TABLE "study"."spaces" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'topic' NOT NULL,
	"code" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"topic_map" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposed_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"export_plugin_name" text,
	"export_repo" text,
	"export_installation_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kernel"."api_tokens" ADD CONSTRAINT "api_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."api_tokens" ADD CONSTRAINT "api_tokens_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "kernel"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."changes" ADD CONSTRAINT "changes_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."changes" ADD CONSTRAINT "changes_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."jobs" ADD CONSTRAINT "jobs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."oauth_codes" ADD CONSTRAINT "oauth_codes_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "kernel"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."oauth_codes" ADD CONSTRAINT "oauth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."oauth_requests" ADD CONSTRAINT "oauth_requests_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "kernel"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."team_invites" ADD CONSTRAINT "team_invites_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."team_invites" ADD CONSTRAINT "team_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."team_members" ADD CONSTRAINT "team_members_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kernel"."team_members" ADD CONSTRAINT "team_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_approvals" ADD CONSTRAINT "wiki_approvals_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_approvals" ADD CONSTRAINT "wiki_approvals_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_citations" ADD CONSTRAINT "wiki_citations_from_page_id_wiki_pages_id_fk" FOREIGN KEY ("from_page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_claims" ADD CONSTRAINT "wiki_claims_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_doc_citations" ADD CONSTRAINT "wiki_doc_citations_from_page_id_wiki_pages_id_fk" FOREIGN KEY ("from_page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_gate_results" ADD CONSTRAINT "wiki_gate_results_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_gate_results" ADD CONSTRAINT "wiki_gate_results_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_links" ADD CONSTRAINT "wiki_links_from_page_id_wiki_pages_id_fk" FOREIGN KEY ("from_page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_pages" ADD CONSTRAINT "wiki_pages_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_pages" ADD CONSTRAINT "wiki_pages_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_pages" ADD CONSTRAINT "wiki_pages_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_revisions" ADD CONSTRAINT "wiki_revisions_page_id_wiki_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "knowledge"."wiki_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."wiki_revisions" ADD CONSTRAINT "wiki_revisions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."personal_teams" ADD CONSTRAINT "personal_teams_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."personal_teams" ADD CONSTRAINT "personal_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."spaces" ADD CONSTRAINT "spaces_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study"."spaces" ADD CONSTRAINT "spaces_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_tokens_user" ON "kernel"."api_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "api_tokens_grant" ON "kernel"."api_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "auth_sessions_user" ON "kernel"."auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "changes_session" ON "kernel"."changes" USING btree ("session_id","at");--> statement-breakpoint
CREATE INDEX "changes_show" ON "kernel"."changes" USING btree ("show_id","at");--> statement-breakpoint
CREATE INDEX "changes_team" ON "kernel"."changes" USING btree ("team_id","at") WHERE team_id is not null;--> statement-breakpoint
CREATE INDEX "changes_entity" ON "kernel"."changes" USING btree ("entity","entity_id","at");--> statement-breakpoint
CREATE INDEX "changes_entity_id" ON "kernel"."changes" USING btree ("entity_id","at");--> statement-breakpoint
CREATE INDEX "changes_group" ON "kernel"."changes" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "changes_show_client" ON "kernel"."changes" USING btree ("show_id","via","client_name") WHERE "kernel"."changes"."client_name" is not null;--> statement-breakpoint
CREATE INDEX "jobs_queue" ON "kernel"."jobs" USING btree ("status","run_after");--> statement-breakpoint
CREATE INDEX "jobs_session" ON "kernel"."jobs" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_show" ON "kernel"."jobs" USING btree ("show_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_finished" ON "kernel"."jobs" USING btree ("kind","status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_one_active_comment_fetch" ON "kernel"."jobs" USING btree ("session_id") WHERE kind = 'youtube_comments' and status in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "team_invites_email" ON "kernel"."team_invites" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "team_one_owner" ON "kernel"."team_members" USING btree ("team_id") WHERE role = 'owner';--> statement-breakpoint
CREATE INDEX "team_members_user" ON "kernel"."team_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "wiki_approvals_page" ON "knowledge"."wiki_approvals" USING btree ("page_id","created_at");--> statement-breakpoint
CREATE INDEX "wiki_citations_session" ON "knowledge"."wiki_citations" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "wiki_doc_citations_doc" ON "knowledge"."wiki_doc_citations" USING btree ("doc_id");--> statement-breakpoint
CREATE INDEX "wiki_gate_results_page" ON "knowledge"."wiki_gate_results" USING btree ("page_id","gate","created_at");--> statement-breakpoint
CREATE INDEX "wiki_links_target" ON "knowledge"."wiki_links" USING btree ("target_norm");--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_pages_title" ON "knowledge"."wiki_pages" USING btree ("show_id","title_norm") WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_pages_team_title" ON "knowledge"."wiki_pages" USING btree ("team_id","title_norm") WHERE deleted_at is null and team_id is not null;--> statement-breakpoint
CREATE INDEX "wiki_pages_search" ON "knowledge"."wiki_pages" USING gin ("search");--> statement-breakpoint
CREATE INDEX "wiki_pages_show" ON "knowledge"."wiki_pages" USING btree ("show_id");--> statement-breakpoint
CREATE INDEX "wiki_pages_session" ON "knowledge"."wiki_pages" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_pages_one_hub" ON "knowledge"."wiki_pages" USING btree ("show_id") WHERE kind = 'hub' and deleted_at is null;--> statement-breakpoint
CREATE INDEX "wiki_uploads_expires" ON "knowledge"."wiki_uploads" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_teams_team" ON "study"."personal_teams" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "spaces_team" ON "study"."spaces" USING btree ("team_id");--> statement-breakpoint
CREATE UNIQUE INDEX "spaces_team_code" ON "study"."spaces" USING btree ("team_id","code");