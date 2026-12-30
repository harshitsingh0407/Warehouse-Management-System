CREATE TABLE "asn_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"asn_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"expected_qty" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asn_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "asn_lines_qty_ck" CHECK (expected_qty > 0)
);
--> statement-breakpoint
CREATE TABLE "asns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"asn_number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"expected_date" date,
	"notes" text,
	"carrier" text,
	"trailer_no" text,
	"dock_location_id" uuid,
	"arrived_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asns_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "asns_number_ck" CHECK (asn_number ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
	CONSTRAINT "asns_status_ck" CHECK (status IN ('OPEN','ARRIVED','RECEIVING','RECEIVED','CLOSED','CANCELLED')),
	CONSTRAINT "asns_checked_in_ck" CHECK (status IN ('OPEN','CANCELLED') OR (dock_location_id IS NOT NULL AND arrived_at IS NOT NULL AND carrier IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "receipt_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"asn_id" uuid NOT NULL,
	"asn_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"condition" text NOT NULL,
	"location_id" uuid NOT NULL,
	"movement_id" uuid NOT NULL,
	"note" text,
	"received_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_movement_id" uuid,
	CONSTRAINT "receipt_lines_qty_ck" CHECK (qty > 0),
	CONSTRAINT "receipt_lines_condition_ck" CHECK (condition IN ('GOOD','DAMAGED')),
	CONSTRAINT "receipt_lines_void_ck" CHECK ((voided_at IS NULL) = (void_movement_id IS NULL))
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"from_location_id" uuid NOT NULL,
	"suggested_location_id" uuid,
	"to_location_id" uuid,
	"override_reason" text,
	"note" text,
	"asn_id" uuid,
	"assigned_to" uuid,
	"movement_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "tasks_type_ck" CHECK (type IN ('PUTAWAY')),
	CONSTRAINT "tasks_status_ck" CHECK (status IN ('OPEN','IN_PROGRESS','DONE','CANCELLED')),
	CONSTRAINT "tasks_qty_ck" CHECK (qty > 0),
	CONSTRAINT "tasks_override_reason_ck" CHECK (override_reason IS NULL OR override_reason IN ('BIN_FULL','BIN_DAMAGED','BIN_BLOCKED','OTHER')),
	CONSTRAINT "tasks_done_ck" CHECK (status <> 'DONE' OR (to_location_id IS NOT NULL AND movement_id IS NOT NULL AND completed_at IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "asn_lines" ADD CONSTRAINT "asn_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asn_lines" ADD CONSTRAINT "asn_lines_asn_fk" FOREIGN KEY ("org_id","asn_id") REFERENCES "public"."asns"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asn_lines" ADD CONSTRAINT "asn_lines_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asns" ADD CONSTRAINT "asns_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asns" ADD CONSTRAINT "asns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asns" ADD CONSTRAINT "asns_supplier_fk" FOREIGN KEY ("org_id","supplier_id") REFERENCES "public"."partners"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asns" ADD CONSTRAINT "asns_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asns" ADD CONSTRAINT "asns_dock_location_fk" FOREIGN KEY ("org_id","warehouse_id","dock_location_id") REFERENCES "public"."locations"("org_id","warehouse_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_asn_fk" FOREIGN KEY ("org_id","asn_id") REFERENCES "public"."asns"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_asn_line_fk" FOREIGN KEY ("org_id","asn_line_id") REFERENCES "public"."asn_lines"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_location_fk" FOREIGN KEY ("org_id","location_id") REFERENCES "public"."locations"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_from_location_fk" FOREIGN KEY ("org_id","warehouse_id","from_location_id") REFERENCES "public"."locations"("org_id","warehouse_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_suggested_location_fk" FOREIGN KEY ("org_id","warehouse_id","suggested_location_id") REFERENCES "public"."locations"("org_id","warehouse_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_to_location_fk" FOREIGN KEY ("org_id","warehouse_id","to_location_id") REFERENCES "public"."locations"("org_id","warehouse_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_asn_fk" FOREIGN KEY ("org_id","asn_id") REFERENCES "public"."asns"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asn_lines_asn_line_no_uq" ON "asn_lines" USING btree ("asn_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "asn_lines_asn_item_uq" ON "asn_lines" USING btree ("asn_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asns_org_number_uq" ON "asns" USING btree ("org_id","asn_number");--> statement-breakpoint
CREATE INDEX "asns_org_id_desc_idx" ON "asns" USING btree ("org_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "asns_org_status_idx" ON "asns" USING btree ("org_id","status","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "receipt_lines_org_asn_idx" ON "receipt_lines" USING btree ("org_id","asn_id","id");--> statement-breakpoint
CREATE INDEX "tasks_org_status_idx" ON "tasks" USING btree ("org_id","status","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tasks_org_assignee_idx" ON "tasks" USING btree ("org_id","assigned_to","status");--> statement-breakpoint
CREATE INDEX "tasks_org_asn_idx" ON "tasks" USING btree ("org_id","asn_id");