ALTER TABLE "api_tokens" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_sessions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "changes" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_clients" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_codes" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_requests" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_invites" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "team_members" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "teams" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "text_vectors" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workers" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."api_tokens" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."auth_sessions" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."changes" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."jobs" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."oauth_clients" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."oauth_codes" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."oauth_requests" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."team_invites" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."team_members" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."teams" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."text_vectors" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."users" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "public"."workers" SET SCHEMA "kernel";
--> statement-breakpoint
ALTER TABLE "audio_segments" DROP CONSTRAINT "audio_segments_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "companion_devices" DROP CONSTRAINT "companion_devices_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "compilations" DROP CONSTRAINT "compilations_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "dashboards" DROP CONSTRAINT "dashboards_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "dashboards" DROP CONSTRAINT "dashboards_updated_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "show_grants" DROP CONSTRAINT "show_grants_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "show_grants" DROP CONSTRAINT "show_grants_granted_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "shows" DROP CONSTRAINT "shows_team_id_teams_id_fk";
--> statement-breakpoint
ALTER TABLE "speakers" DROP CONSTRAINT "speakers_team_id_teams_id_fk";
--> statement-breakpoint
ALTER TABLE "speakers" DROP CONSTRAINT "speakers_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "stt_runs" DROP CONSTRAINT "stt_runs_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "team_youtube_cookies" DROP CONSTRAINT "team_youtube_cookies_team_id_teams_id_fk";
--> statement-breakpoint
ALTER TABLE "team_youtube_cookies" DROP CONSTRAINT "team_youtube_cookies_updated_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "topics" DROP CONSTRAINT "topics_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "transcript_edits" DROP CONSTRAINT "transcript_edits_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP CONSTRAINT "wiki_pages_team_id_teams_id_fk";
--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP CONSTRAINT "wiki_pages_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP CONSTRAINT "wiki_pages_updated_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "wiki_revisions" DROP CONSTRAINT "wiki_revisions_author_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "audio_segments" ADD CONSTRAINT "audio_segments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "companion_devices" ADD CONSTRAINT "companion_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compilations" ADD CONSTRAINT "compilations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "show_grants" ADD CONSTRAINT "show_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "kernel"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "show_grants" ADD CONSTRAINT "show_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shows" ADD CONSTRAINT "shows_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stt_runs" ADD CONSTRAINT "stt_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_youtube_cookies" ADD CONSTRAINT "team_youtube_cookies_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_youtube_cookies" ADD CONSTRAINT "team_youtube_cookies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_edits" ADD CONSTRAINT "transcript_edits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_pages" ADD CONSTRAINT "wiki_pages_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "kernel"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_pages" ADD CONSTRAINT "wiki_pages_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_pages" ADD CONSTRAINT "wiki_pages_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_revisions" ADD CONSTRAINT "wiki_revisions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "kernel"."users"("id") ON DELETE set null ON UPDATE no action;