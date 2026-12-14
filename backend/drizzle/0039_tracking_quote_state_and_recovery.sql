CREATE TABLE "scevia"."history_recovery_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dedupe_key" text NOT NULL,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"instrument_id" uuid,
	"base" text,
	"quote" text,
	"range_from" timestamp with time zone NOT NULL,
	"range_through" timestamp with time zone NOT NULL,
	"missing_days" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_failure" text,
	"cursor" text,
	"observations_before" integer,
	"observations_after" integer,
	"remaining_days" integer,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"lease_token" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "scevia"."market_tracking" ADD COLUMN "quote_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "scevia"."market_tracking" ADD COLUMN "quote_reason" text;--> statement-breakpoint
ALTER TABLE "scevia"."market_tracking" ADD COLUMN "last_failure" text;--> statement-breakpoint
ALTER TABLE "scevia"."market_tracking" ADD COLUMN "last_failure_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scevia"."history_recovery_jobs" ADD CONSTRAINT "history_recovery_jobs_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "scevia"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "history_recovery_jobs_dedupe_unique" ON "scevia"."history_recovery_jobs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "history_recovery_jobs_due_idx" ON "scevia"."history_recovery_jobs" USING btree ("status","next_attempt_at");