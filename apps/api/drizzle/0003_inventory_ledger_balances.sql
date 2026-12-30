CREATE TABLE "inventory_balances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"allocated" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_balances_on_hand_ck" CHECK (on_hand >= 0),
	CONSTRAINT "inventory_balances_allocated_ck" CHECK (allocated >= 0 AND allocated <= on_hand)
);
--> statement-breakpoint
CREATE TABLE "inventory_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"movement_id" uuid NOT NULL,
	"type" text NOT NULL,
	"location_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"qty_delta" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"reason" text,
	"note" text,
	"reference" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_tx_qty_ck" CHECK (qty_delta <> 0),
	CONSTRAINT "inventory_tx_balance_ck" CHECK (balance_after >= 0),
	CONSTRAINT "inventory_tx_type_ck" CHECK (type IN ('RECEIPT','MOVE','ADJUSTMENT','PICK','SHIP')),
	CONSTRAINT "inventory_tx_reason_ck" CHECK (reason IS NULL OR reason IN ('INITIAL_STOCK','FOUND','LOST','DAMAGED','COUNT_VARIANCE','DATA_CORRECTION')),
	CONSTRAINT "inventory_tx_adjustment_reason_ck" CHECK (type <> 'ADJUSTMENT' OR reason IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_location_fk" FOREIGN KEY ("org_id","location_id") REFERENCES "public"."locations"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_balances" ADD CONSTRAINT "inventory_balances_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_tx_location_fk" FOREIGN KEY ("org_id","location_id") REFERENCES "public"."locations"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_tx_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "public"."items"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_balances_org_loc_item_uq" ON "inventory_balances" USING btree ("org_id","location_id","item_id");--> statement-breakpoint
CREATE INDEX "inventory_balances_org_item_idx" ON "inventory_balances" USING btree ("org_id","item_id");--> statement-breakpoint
CREATE INDEX "inventory_tx_org_created_idx" ON "inventory_transactions" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inventory_tx_org_item_created_idx" ON "inventory_transactions" USING btree ("org_id","item_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inventory_tx_org_loc_created_idx" ON "inventory_transactions" USING btree ("org_id","location_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inventory_tx_org_movement_idx" ON "inventory_transactions" USING btree ("org_id","movement_id");