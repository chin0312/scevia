CREATE TABLE "scevia"."provider_credentials" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"nonce" text NOT NULL,
	"sealed" text NOT NULL,
	"tag" text NOT NULL,
	"scopes" jsonb NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scevia"."provider_credentials" ADD CONSTRAINT "provider_credentials_account_id_provider_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "scevia"."provider_accounts"("id") ON DELETE cascade ON UPDATE no action;