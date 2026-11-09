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

-- The lines of an order can be rewritten while it is a draft, and never afterwards
-- (docs/data-model.md). The rule is here and not only in the service, so that no later code
-- path can forget it. The service holds the order's row lock when it changes a line, so the
-- status that is read here cannot change before the transaction ends.
CREATE FUNCTION "order_items_only_in_drafts"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  line RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN line := OLD; ELSE line := NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "orders"
    WHERE "clinic_group_id" = line."clinic_group_id" AND "id" = line."order_id" AND "status" = 'draft'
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

-- Clinical rows are never deleted. The application's role cannot remove an order or a result.
-- It can remove the lines of a draft, which is how a draft is rewritten.
REVOKE DELETE ON "orders", "lab_results" FROM "wardline_app";
