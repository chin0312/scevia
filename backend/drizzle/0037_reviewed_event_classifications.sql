CREATE TABLE "scevia"."reviewed_event_classifications" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"region" text NOT NULL,
	"subcategory" text,
	"evidence" text NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reviewed_event_classification_evidence_required" CHECK (length(trim("scevia"."reviewed_event_classifications"."evidence")) > 0)
);
--> statement-breakpoint
ALTER TABLE "scevia"."reviewed_event_classifications" ADD CONSTRAINT "reviewed_event_classifications_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "scevia"."events"("id") ON DELETE cascade ON UPDATE no action;