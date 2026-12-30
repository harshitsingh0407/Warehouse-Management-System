-- Hand-written migration (drizzle-kit generate --custom): things the schema DSL can't express.
--
-- Make audit_log APPEND-ONLY. Rows may be inserted, never changed or removed. Enforced by the
-- database itself, so it holds even if application code has a bug or the API is compromised.
-- (TRUNCATE is a table-owner privilege; in production the runtime role will not own tables —
-- see handbook 03 "Roles at scale".)
CREATE OR REPLACE FUNCTION audit_log_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_change();
