ALTER TABLE "ci_installations" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "repo_github_id" bigint;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "base_branch" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "branch" text DEFAULT 'devdigest/ci';--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "pr_number" integer;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "pr_url" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "last_commit_sha" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "options" jsonb;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "workflow_yaml" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "agent_version" integer;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "agent_slug" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "workflow_format_version" integer;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "exported_fingerprint" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "applied_fingerprint" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "config_fingerprint" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "exported_files" jsonb;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "applied_commit_sha" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "last_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "sync_cursor" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "last_sync_error_code" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "last_sync_error_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "repo_full_name" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "repo_github_id" bigint;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "workflow_run_id" bigint;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "run_attempt" integer;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "head_sha" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "base_sha" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "execution_status" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "verdict" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "review_event" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "review_event_fallback" boolean;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "publish_status" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "publish_error" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "artifact_schema_version" integer;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "config_fingerprint" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "attribution" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "agent_name" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "agent_slug" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "run_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD CONSTRAINT "ci_installations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ci_installations_ws_repo_active_uq" ON "ci_installations" USING btree ("workspace_id","repo") WHERE "ci_installations"."status" <> 'replaced';--> statement-breakpoint
CREATE INDEX "ci_runs_ran_at_id_idx" ON "ci_runs" USING btree ("ran_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_agent_run_id_uq" UNIQUE("agent_run_id");--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_identity_uq" UNIQUE("repo_github_id","workflow_run_id","run_attempt");--> statement-breakpoint
-- Hand-added: drizzle cannot express a data backfill. Legacy rows get the agent workspace; their status stays NULL, so the partial unique index ignores them.
UPDATE "ci_installations" AS ci SET "workspace_id" = a."workspace_id" FROM "agents" AS a WHERE ci."agent_id" = a."id" AND ci."workspace_id" IS NULL;
