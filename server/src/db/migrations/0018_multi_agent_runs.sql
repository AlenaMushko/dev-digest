ALTER TABLE "multi_agent_runs" ADD COLUMN "status" text DEFAULT 'running' NOT NULL;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD COLUMN "recovered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD COLUMN "agent_count" integer;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD COLUMN "concurrency_limit" integer;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD COLUMN "request_hash" text;--> statement-breakpoint
UPDATE "multi_agent_runs" SET "status" = 'failed', "agent_count" = 0, "concurrency_limit" = 1;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ALTER COLUMN "agent_count" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ALTER COLUMN "concurrency_limit" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "multi_agent_runs" ADD CONSTRAINT "multi_agent_runs_status_check" CHECK ("multi_agent_runs"."status" in ('running', 'done', 'partial', 'failed'));--> statement-breakpoint
CREATE UNIQUE INDEX "multi_agent_runs_running_pr_uq" ON "multi_agent_runs" USING btree ("pr_id") WHERE "multi_agent_runs"."status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "multi_agent_runs_ws_idem_uq" ON "multi_agent_runs" USING btree ("workspace_id","idempotency_key") WHERE "multi_agent_runs"."idempotency_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "multi_agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_multi_agent_run_id_multi_agent_runs_id_fk" FOREIGN KEY ("multi_agent_run_id") REFERENCES "public"."multi_agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_multi_agent_run_idx" ON "agent_runs" USING btree ("multi_agent_run_id");
