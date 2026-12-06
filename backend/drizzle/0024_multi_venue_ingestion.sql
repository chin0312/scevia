CREATE TABLE "scevia"."instrument_upstream_references" (
	"instrument_id" uuid PRIMARY KEY NOT NULL,
	"venue" text NOT NULL,
	"native_market" text,
	"native_instrument" text,
	"identity" text NOT NULL,
	"relation" text NOT NULL,
	"provenance" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scevia"."jupiter_position_markets" (
	"position_account" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"owner" text NOT NULL,
	"side" text,
	"source" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scevia"."provider_request_budgets" (
	"provider" text NOT NULL,
	"window" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_request_budgets_provider_window_window_start_pk" PRIMARY KEY("provider","window","window_start"),
	CONSTRAINT "provider_request_budgets_used" CHECK ("scevia"."provider_request_budgets"."used" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scevia"."solana_execution_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"signature" text NOT NULL,
	"instruction_index" integer NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone,
	"retrieved_at" timestamp with time zone NOT NULL,
	"program" text NOT NULL,
	"kind" text NOT NULL,
	"order_id" text,
	"owner" text,
	"position_account" text,
	"native_market" text,
	"attribution" text NOT NULL,
	"instrument_id" uuid,
	"side" text,
	"settlement_mint" text,
	"contracts" numeric(38, 18),
	"price" numeric(38, 18),
	"notional" numeric(38, 18),
	"fee" numeric(38, 18),
	"integrator_fee" numeric(38, 18),
	"protocol_fee" numeric(38, 18),
	"settlement_amount" numeric(38, 18),
	"transfer_verified" boolean NOT NULL,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scevia"."solana_ingestion_checkpoints" (
	"scope" text PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"last_slot" bigint,
	"last_signature" text,
	"backfill_from_slot" bigint,
	"stream_status" text DEFAULT 'idle' NOT NULL,
	"stream_heartbeat_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scevia"."solana_ingestion_failures" (
	"signature" text NOT NULL,
	"scope" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_error" text NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "solana_ingestion_failures_signature_scope_pk" PRIMARY KEY("signature","scope")
);
--> statement-breakpoint
CREATE TABLE "scevia"."underlying_market_mappings" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"underlying" text NOT NULL,
	"reference_id" text NOT NULL,
	"condition" text NOT NULL,
	"threshold" numeric(38, 18),
	"observation_starts_at" timestamp with time zone,
	"observation_ends_at" timestamp with time zone,
	"settlement_source" text NOT NULL,
	"yes_outcome" text NOT NULL,
	"review" text NOT NULL,
	"evidence" text NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scevia"."instrument_upstream_references" ADD CONSTRAINT "instrument_upstream_references_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "scevia"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."solana_execution_evidence" ADD CONSTRAINT "solana_execution_evidence_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "scevia"."instruments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."underlying_market_mappings" ADD CONSTRAINT "underlying_market_mappings_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "scevia"."markets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instrument_upstream_references_native_idx" ON "scevia"."instrument_upstream_references" USING btree ("venue","native_market","native_instrument");--> statement-breakpoint
CREATE INDEX "jupiter_position_markets_market_idx" ON "scevia"."jupiter_position_markets" USING btree ("market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "solana_execution_evidence_instruction_unique" ON "scevia"."solana_execution_evidence" USING btree ("signature","instruction_index");--> statement-breakpoint
CREATE INDEX "solana_execution_evidence_instrument_idx" ON "scevia"."solana_execution_evidence" USING btree ("instrument_id","block_time");--> statement-breakpoint
CREATE INDEX "solana_execution_evidence_position_idx" ON "scevia"."solana_execution_evidence" USING btree ("position_account");--> statement-breakpoint
CREATE INDEX "solana_execution_evidence_owner_idx" ON "scevia"."solana_execution_evidence" USING btree ("owner","block_time");--> statement-breakpoint
CREATE INDEX "solana_ingestion_failures_due_idx" ON "scevia"."solana_ingestion_failures" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "underlying_market_mappings_underlying_idx" ON "scevia"."underlying_market_mappings" USING btree ("underlying");