-- Four new tables, so nothing here rewrites or scans existing rows. Their foreign keys take a
-- short lock on "visits", "patients" and "clinics", and fail after three seconds instead of
-- queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "order_kind" AS ENUM ('prescription', 'lab');

-- CreateEnum
CREATE TYPE "order_status" AS ENUM ('draft', 'signed', 'sent', 'acknowledged', 'rejected', 'completed', 'cancelled');

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "kind" "order_kind" NOT NULL,
    "status" "order_status" NOT NULL DEFAULT 'draft',
    "ordered_by_account_id" UUID NOT NULL,
    "signed_by_account_id" UUID,
    "signed_at" TIMESTAMPTZ(3),
    "cancelled_by_account_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_reason" TEXT,
    "partner_ref" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prescription_items" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "medication" TEXT NOT NULL,
    "directions" TEXT NOT NULL,
    "quantity" TEXT NOT NULL,
    "refills" TEXT NOT NULL,

    CONSTRAINT "prescription_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_order_items" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "test" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "lab_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_results" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "test_text" TEXT NOT NULL,
    "value_text" TEXT NOT NULL,
    "unit_text" TEXT,
    "reference_text" TEXT,
    "reported_at" TIMESTAMPTZ(3) NOT NULL,
    "released_at" TIMESTAMPTZ(3),
    "released_by_account_id" UUID,
    "release_note" TEXT,
    "superseded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lab_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "orders_clinic_group_id_patient_id_id_idx" ON "orders"("clinic_group_id", "patient_id", "id");

-- CreateIndex
CREATE INDEX "orders_clinic_group_id_visit_id_idx" ON "orders"("clinic_group_id", "visit_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_clinic_group_id_id_key" ON "orders"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "prescription_items_clinic_group_id_order_id_position_key" ON "prescription_items"("clinic_group_id", "order_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "lab_order_items_clinic_group_id_order_id_position_key" ON "lab_order_items"("clinic_group_id", "order_id", "position");

-- CreateIndex
CREATE INDEX "lab_results_clinic_group_id_order_id_id_idx" ON "lab_results"("clinic_group_id", "order_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "lab_results_clinic_group_id_id_key" ON "lab_results"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "lab_results_clinic_group_id_superseded_by_id_key" ON "lab_results"("clinic_group_id", "superseded_by_id");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_clinic_group_id_visit_id_fkey" FOREIGN KEY ("clinic_group_id", "visit_id") REFERENCES "visits"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescription_items" ADD CONSTRAINT "prescription_items_clinic_group_id_order_id_fkey" FOREIGN KEY ("clinic_group_id", "order_id") REFERENCES "orders"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_clinic_group_id_order_id_fkey" FOREIGN KEY ("clinic_group_id", "order_id") REFERENCES "orders"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_clinic_group_id_order_id_fkey" FOREIGN KEY ("clinic_group_id", "order_id") REFERENCES "orders"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_clinic_group_id_superseded_by_id_fkey" FOREIGN KEY ("clinic_group_id", "superseded_by_id") REFERENCES "lab_results"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A draft has no signature, and whatever came after the signature has one. A cancelled order
-- may have been either. Who signed, cancelled or released is named exactly when it happened.
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_signed_at" CHECK ("status" = 'cancelled' OR ("status" <> 'draft') = ("signed_at" IS NOT NULL)),
  ADD CONSTRAINT "orders_signed_by" CHECK (("signed_at" IS NULL) = ("signed_by_account_id" IS NULL)),
  ADD CONSTRAINT "orders_cancelled" CHECK (
    ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_reason" IS NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by_account_id" IS NULL)
  );
ALTER TABLE "lab_results"
  ADD CONSTRAINT "lab_results_released" CHECK (("released_at" IS NULL) = ("released_by_account_id" IS NULL));

-- An order that has left the draft never changes its lines, its kind or who wrote it, and it
-- never returns to draft (docs/data-model.md). The rules are here and not only in the service,
-- so that no later code path, such as the partner answers of WL-42, can forget them (D154).

-- The lines of an order can be rewritten only while it is a draft. An update that moved a line
-- between orders would change a signed order from the row of a draft, so a line keeps its order
-- and its group: no path moves one. Both the order a change leaves and the one it joins are
-- the same row here, and both are checked.
CREATE FUNCTION "order_items_only_in_drafts"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  line RECORD;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."order_id" <> OLD."order_id" OR NEW."clinic_group_id" <> OLD."clinic_group_id") THEN
    RAISE EXCEPTION 'A line cannot move to another order' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN line := OLD; ELSE line := NEW; END IF;
  -- FOR SHARE waits for a signature that is in flight and blocks one that would start now, so
  -- the status read here is the one the line change is judged against, with no service lock to
  -- rely on. The service takes the stronger lock first, so nothing changes for it.
  IF NOT EXISTS (
    SELECT 1 FROM "orders"
    WHERE "clinic_group_id" = line."clinic_group_id" AND "id" = line."order_id" AND "status" = 'draft'
    FOR SHARE
  ) THEN
    RAISE EXCEPTION 'The lines of an order that is no longer a draft cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN line;
END
$$;

CREATE TRIGGER "prescription_items_only_in_drafts" BEFORE INSERT OR UPDATE OR DELETE ON "prescription_items"
  FOR EACH ROW EXECUTE FUNCTION "order_items_only_in_drafts"();

CREATE TRIGGER "lab_order_items_only_in_drafts" BEFORE INSERT OR UPDATE OR DELETE ON "lab_order_items"
  FOR EACH ROW EXECUTE FUNCTION "order_items_only_in_drafts"();

-- The order's own row, once it has left the draft. The status moves on and may become
-- cancelled, but never draft again; the cancellation, partner_ref and version stay free.
-- Everything that says what the order is and who put their name to it is fixed.
CREATE FUNCTION "orders_keep_signed"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'draft' THEN
    IF NEW."status" = 'draft' THEN
      RAISE EXCEPTION 'An order that has left the draft cannot return to it' USING ERRCODE = 'restrict_violation';
    END IF;
    IF ROW(NEW."kind", NEW."visit_id", NEW."patient_id", NEW."clinic_id", NEW."ordered_by_account_id", NEW."signed_by_account_id", NEW."signed_at")
       IS DISTINCT FROM
       ROW(OLD."kind", OLD."visit_id", OLD."patient_id", OLD."clinic_id", OLD."ordered_by_account_id", OLD."signed_by_account_id", OLD."signed_at") THEN
      RAISE EXCEPTION 'What an order is and who signed it cannot change once it has left the draft' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "orders_keep_signed" BEFORE UPDATE ON "orders"
  FOR EACH ROW EXECUTE FUNCTION "orders_keep_signed"();

-- Clinical rows are never deleted. The application's role cannot remove an order or a result.
-- It can remove the lines of a draft, which is how a draft is rewritten.
REVOKE DELETE ON "orders", "lab_results" FROM "wardline_app";
