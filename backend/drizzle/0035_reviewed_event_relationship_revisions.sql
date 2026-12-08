CREATE TABLE "scevia"."event_relationship_revisions" (
	"event_a_id" uuid NOT NULL,
	"event_b_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"relationship_class" "scevia"."relationship_class" NOT NULL,
	"review" "scevia"."relationship_review" NOT NULL,
	"evidence" text NOT NULL,
	"reviewer" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "event_relationship_revision_ordered" CHECK ("scevia"."event_relationship_revisions"."event_a_id" < "scevia"."event_relationship_revisions"."event_b_id"),
	CONSTRAINT "event_relationship_revision_positive" CHECK ("scevia"."event_relationship_revisions"."revision" > 0),
	CONSTRAINT "event_relationship_revision_evidence" CHECK (length(trim("scevia"."event_relationship_revisions"."evidence")) > 0)
);
--> statement-breakpoint
ALTER TABLE "scevia"."event_relationship_revisions" ADD CONSTRAINT "event_relationship_revisions_event_a_id_events_id_fk" FOREIGN KEY ("event_a_id") REFERENCES "scevia"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."event_relationship_revisions" ADD CONSTRAINT "event_relationship_revisions_event_b_id_events_id_fk" FOREIGN KEY ("event_b_id") REFERENCES "scevia"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scevia"."event_relationship_revisions" ADD CONSTRAINT "event_relationship_revisions_reviewer_users_id_fk" FOREIGN KEY ("reviewer") REFERENCES "scevia"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_relationship_revision_unique" ON "scevia"."event_relationship_revisions" USING btree ("event_a_id","event_b_id","revision");