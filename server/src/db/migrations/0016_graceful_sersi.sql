ALTER TABLE "onboarding" ALTER COLUMN "json" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ALTER COLUMN "generated_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "onboarding" ALTER COLUMN "generated_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tour_index_sha" text;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tour_head_sha" text;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tour_model" text;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tour_tokens_in" integer;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tour_tokens_out" integer;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tour_coverage" jsonb;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "generation_id" uuid;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "attempt_model" text;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "attempt_tokens_in" integer;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "attempt_tokens_out" integer;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "attempt_coverage" jsonb;