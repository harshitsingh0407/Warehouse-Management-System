CREATE TABLE "item_barcodes" (
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"barcode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_barcodes_pk" PRIMARY KEY("org_id","barcode"),
	CONSTRAINT "item_barcodes_barcode_ck" CHECK (barcode ~ '^[A-Z0-9-]{4,64}$')
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"uom" text DEFAULT 'EA' NOT NULL,
	"home_location_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "items_sku_ck" CHECK (sku ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
	CONSTRAINT "items_uom_ck" CHECK (uom IN ('EA'))
);
--> statement-breakpoint
CREATE TABLE "locations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"parent_id" uuid,
	"code" text NOT NULL,
	"name" text,
	"kind" text NOT NULL,
	"type" text NOT NULL,
	"path" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "locations_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "locations_org_wh_id_uq" UNIQUE("org_id","warehouse_id","id"),
	CONSTRAINT "locations_code_ck" CHECK (code ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
	CONSTRAINT "locations_kind_ck" CHECK (kind IN ('ZONE','AISLE','RACK','LEVEL','BIN')),
	CONSTRAINT "locations_type_ck" CHECK (type IN ('RECEIVING','STORAGE','STAGING','SHIPPING','QUARANTINE')),
	CONSTRAINT "locations_not_own_parent_ck" CHECK (parent_id IS NULL OR parent_id <> id)
);
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"type" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"address_line1" text,
	"city" text,
	"postal_code" text,
	"country" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partners_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "partners_code_ck" CHECK (code ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
	CONSTRAINT "partners_type_ck" CHECK (type IN ('SUPPLIER','CUSTOMER')),
	CONSTRAINT "partners_country_ck" CHECK (country IS NULL OR country ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "warehouses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warehouses_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "warehouses_code_ck" CHECK (code ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$')
);
--> statement-breakpoint
ALTER TABLE "item_barcodes" ADD CONSTRAINT "item_barcodes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_barcodes" ADD CONSTRAINT "item_barcodes_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_home_location_fk" FOREIGN KEY ("org_id","home_location_id") REFERENCES "public"."locations"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_parent_fk" FOREIGN KEY ("org_id","warehouse_id","parent_id") REFERENCES "public"."locations"("org_id","warehouse_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_barcodes_item_idx" ON "item_barcodes" USING btree ("org_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "items_org_sku_uq" ON "items" USING btree ("org_id","sku");--> statement-breakpoint
CREATE UNIQUE INDEX "locations_org_wh_code_uq" ON "locations" USING btree ("org_id","warehouse_id","code");--> statement-breakpoint
CREATE INDEX "locations_org_code_idx" ON "locations" USING btree ("org_id","code");--> statement-breakpoint
CREATE INDEX "locations_org_wh_path_idx" ON "locations" USING btree ("org_id","warehouse_id","path" text_pattern_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "partners_org_code_uq" ON "partners" USING btree ("org_id","code");--> statement-breakpoint
CREATE INDEX "partners_org_type_idx" ON "partners" USING btree ("org_id","type","code");--> statement-breakpoint
CREATE UNIQUE INDEX "warehouses_org_code_uq" ON "warehouses" USING btree ("org_id","code");