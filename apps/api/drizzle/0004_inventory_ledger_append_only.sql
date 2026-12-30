-- Hand-written migration (drizzle-kit generate --custom): make the inventory ledger APPEND-ONLY.
--
-- inventory_transactions is the proof of every stock number (ADR-0005). Rows may be inserted,
-- never changed or removed: a mistake is corrected with a compensating ADJUSTMENT row, exactly
-- like an accountant reverses a journal entry instead of erasing it. The database enforces
-- this itself, so it holds even if application code has a bug.
--
-- Same pattern as audit_log (migration 0001). TRUNCATE stays possible for the table owner
-- (test resets); in production the runtime role will not own the tables (handbook 03).
CREATE OR REPLACE FUNCTION inventory_transactions_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory_transactions is append-only: % is not allowed (post a compensating ADJUSTMENT instead)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER inventory_transactions_no_update_delete
  BEFORE UPDATE OR DELETE ON inventory_transactions
  FOR EACH ROW EXECUTE FUNCTION inventory_transactions_reject_change();
