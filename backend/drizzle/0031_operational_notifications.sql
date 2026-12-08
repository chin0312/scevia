CREATE TABLE "scevia"."operational_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"portfolio_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"kind" text NOT NULL,
	"account_id" uuid,
	"market_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "scevia"."operational_notifications" ADD CONSTRAINT "operational_notifications_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "scevia"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."operational_notifications" ADD CONSTRAINT "operational_notifications_portfolio_id_portfolios_id_fk" FOREIGN KEY ("portfolio_id") REFERENCES "scevia"."portfolios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."operational_notifications" ADD CONSTRAINT "operational_notifications_account_id_provider_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "scevia"."provider_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."operational_notifications" ADD CONSTRAINT "operational_notifications_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "scevia"."markets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operational_notification_event_unique" ON "scevia"."operational_notifications" USING btree ("owner_id","event_key");--> statement-breakpoint
CREATE INDEX "operational_notification_inbox_idx" ON "scevia"."operational_notifications" USING btree ("owner_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "operational_notification_unread_idx" ON "scevia"."operational_notifications" USING btree ("owner_id") WHERE "scevia"."operational_notifications"."read_at" is null;