-- A blocked migration fails instead of queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- Expand only: new columns that are empty or have a constant default, and one index on a
-- table of a few rows. To go back, drop the index, the trigger, both functions below and the
-- three columns, and grant EXECUTE on ensure_audit_partitions(DATE, INTEGER) to wardline_app
-- again.
-- AlterTable
ALTER TABLE "break_glass_grants" ADD COLUMN     "review_clinic_ids" UUID[] DEFAULT ARRAY[]::UUID[],
ADD COLUMN     "review_note" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "break_glass_grants_clinic_group_id_id_idx" ON "break_glass_grants"("clinic_group_id", "id" DESC);

-- The rest is not in the Prisma schema.

-- The review is four columns, and the application's role may write those and nothing else
-- of a grant. `review_clinic_ids` is set when the grant is made and is not among them.
GRANT UPDATE ("reviewed_at", "review_note") ON "break_glass_grants" TO "wardline_app";

-- A review is written once, and never by the clinician who opened the grant. Whoever comes
-- second, wants to change a finding, or reviews their own access is refused by the table and
-- not only by the service.
CREATE FUNCTION "break_glass_review_once"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."reviewed_by" IS NOT NULL THEN
    RAISE EXCEPTION 'break-glass grant % has been reviewed', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."reviewed_by" = OLD."account_id" THEN
    RAISE EXCEPTION 'break-glass grant % cannot be reviewed by the account that opened it', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "break_glass_grants_review_once" BEFORE UPDATE ON "break_glass_grants"
  FOR EACH ROW EXECUTE FUNCTION "break_glass_review_once"();

-- The monthly partitions of the audit log, for the job that keeps them ahead of the calendar.
--
-- The application's role cannot create tables, and must not be able to. This function runs
-- with the rights of its owner (SECURITY DEFINER), who owns the audit log, and the role gets
-- EXECUTE on it and nothing more. It takes no arguments on purpose: whoever can call it can
-- only make the partitions of this month and the next three, in the `audit` schema, with the
-- names and bounds written here. `search_path` is fixed, and every name below carries its
-- schema, so a table or function that somebody else created cannot stand in for ours.
--
-- A month that has its partition is skipped without taking a lock. A month whose rows sit in
-- the default partition cannot get one: PostgreSQL refuses, because those rows would belong
-- to the new partition. Such a month is counted in `blocked_months` and the others are still
-- made. `stray_rows` is the number of rows in the default partition, which should be none.
-- Two sessions may call this at once: the second waits, finds the month made, and goes on.
--
-- Months are cut in UTC whatever the time zone of the session, as in ensure_audit_partitions.
CREATE FUNCTION "ensure_next_audit_partitions"()
RETURNS TABLE ("stray_rows" BIGINT, "blocked_months" INTEGER)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '3s' AS $$
DECLARE
  this_month TIMESTAMP := pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC');
  month_start TIMESTAMP;
  part_name TEXT;
BEGIN
  blocked_months := 0;
  FOR n IN 0 .. 3 LOOP
    month_start := this_month + pg_catalog.make_interval(months => n);
    part_name := 'audit_events_' || pg_catalog.to_char(month_start, 'YYYY_MM');
    CONTINUE WHEN pg_catalog.to_regclass(pg_catalog.format('audit.%I', part_name)) IS NOT NULL;
    BEGIN
      EXECUTE pg_catalog.format(
        'CREATE TABLE audit.%I PARTITION OF public.audit_events FOR VALUES FROM (%L) TO (%L)',
        part_name,
        month_start AT TIME ZONE 'UTC',
        (month_start + INTERVAL '1 month') AT TIME ZONE 'UTC'
      );
    EXCEPTION
      WHEN check_violation THEN
        blocked_months := blocked_months + 1;
      WHEN duplicate_table THEN
        -- Another session made it between the look above and here. Nothing is wrong.
        NULL;
    END;
  END LOOP;
  SELECT pg_catalog.count(*) INTO stray_rows FROM audit.audit_events_default;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION "ensure_next_audit_partitions"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "ensure_next_audit_partitions"() TO "wardline_app";

-- Nothing in the application calls the older function, and with it the application's role
-- could ask for any number of tables. Migrations and the owner still use it.
REVOKE EXECUTE ON FUNCTION "ensure_audit_partitions"(DATE, INTEGER) FROM "wardline_app";
