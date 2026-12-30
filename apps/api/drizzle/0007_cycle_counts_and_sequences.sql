CREATE TABLE "count_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"expected_qty" integer NOT NULL,
	"counted_qty" integer NOT NULL,
	"status" text DEFAULT 'COUNTED' NOT NULL,
	"counted_by" uuid,
	"counted_at" timestamp with time zone NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"movement_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "count_lines_qty_ck" CHECK (expected_qty >= 0 AND counted_qty >= 0),
	CONSTRAINT "count_lines_attempt_ck" CHECK (attempt >= 1),
	CONSTRAINT "count_lines_status_ck" CHECK (status IN ('COUNTED','APPROVED','SUPERSEDED')),
	CONSTRAINT "count_lines_approved_ck" CHECK (status <> 'APPROVED' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND (counted_qty = expected_qty OR movement_id IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "counts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"count_number" text NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"status" text DEFAULT 'COUNTING' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"review_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"approved_by" uuid,
	"cancelled_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "counts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "counts_status_ck" CHECK (status IN ('COUNTING','REVIEW','CLOSED','CANCELLED')),
	CONSTRAINT "counts_closed_ck" CHECK (status <> 'CLOSED' OR (closed_at IS NOT NULL AND approved_by IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "org_sequences" (
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"value" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "org_sequences_pk" PRIMARY KEY("org_id","name"),
	CONSTRAINT "org_sequences_value_ck" CHECK ("org_sequences"."value" >= 0)
);
--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_qty_ck";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_type_ck";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_source_ck";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_done_ck";--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "item_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "qty" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "count_id" uuid;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_counted_by_users_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_count_fk" FOREIGN KEY ("org_id","count_id") REFERENCES "public"."counts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_location_fk" FOREIGN KEY ("org_id","warehouse_id","location_id") REFERENCES "public"."locations"("org_id","warehouse_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "count_lines" ADD CONSTRAINT "count_lines_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counts" ADD CONSTRAINT "counts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counts" ADD CONSTRAINT "counts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counts" ADD CONSTRAINT "counts_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counts" ADD CONSTRAINT "counts_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_sequences" ADD CONSTRAINT "org_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "count_lines_task_item_uq" ON "count_lines" USING btree ("task_id","item_id");--> statement-breakpoint
CREATE INDEX "count_lines_org_count_idx" ON "count_lines" USING btree ("org_id","count_id","location_id","attempt");--> statement-breakpoint
CREATE UNIQUE INDEX "counts_org_number_uq" ON "counts" USING btree ("org_id","count_number");--> statement-breakpoint
CREATE INDEX "counts_org_id_desc_idx" ON "counts" USING btree ("org_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "counts_org_status_idx" ON "counts" USING btree ("org_id","status","id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_count_fk" FOREIGN KEY ("org_id","count_id") REFERENCES "public"."counts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_org_count_idx" ON "tasks" USING btree ("org_id","count_id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_item_ck" CHECK ((type = 'COUNT' AND item_id IS NULL AND qty IS NULL) OR (type <> 'COUNT' AND item_id IS NOT NULL AND qty > 0));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_type_ck" CHECK (type IN ('PUTAWAY','PICK','COUNT'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_source_ck" CHECK ((type = 'PUTAWAY' AND asn_id IS NOT NULL) OR (type = 'PICK' AND order_id IS NOT NULL AND allocation_id IS NOT NULL) OR (type = 'COUNT' AND count_id IS NOT NULL));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_done_ck" CHECK (status <> 'DONE' OR (completed_at IS NOT NULL AND (type = 'COUNT' OR (to_location_id IS NOT NULL AND movement_id IS NOT NULL))));