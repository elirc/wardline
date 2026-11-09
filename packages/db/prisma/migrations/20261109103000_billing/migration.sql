-- New tables only, so nothing here rewrites or scans existing rows. Their foreign keys take a
-- short lock on "clinic_groups", "clinics", "patients", "visits" and "insurance_policies", and
-- fail after three seconds instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "charge_status" AS ENUM ('unpriced', 'billable', 'voided');

-- CreateEnum
CREATE TYPE "claim_status" AS ENUM ('draft', 'submitted', 'accepted', 'rejected', 'paid', 'denied');

-- CreateTable
CREATE TABLE "service_codes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "unit_price_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "service_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charges" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "service_code_id" UUID,
    "code" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_cents" INTEGER NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "status" "charge_status" NOT NULL,
    "source_event_id" UUID NOT NULL,
    "voided_reason" TEXT,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_account_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claims" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "service_date" DATE NOT NULL,
    "policy_id" UUID NOT NULL,
    "payer_code" TEXT NOT NULL,
    "payer_name" TEXT NOT NULL,
    "member_number" TEXT NOT NULL,
    "group_number" TEXT,
    "status" "claim_status" NOT NULL DEFAULT 'draft',
    "billed_cents" INTEGER NOT NULL,
    "paid_cents" INTEGER,
    "patient_owes_cents" INTEGER,
    "submitted_at" TIMESTAMPTZ(3),
    "partner_ref" TEXT,
    "replaces_claim_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_lines" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_cents" INTEGER NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "status" "claim_status" NOT NULL,
    "by_account_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_codes_clinic_group_id_id_key" ON "service_codes"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "service_codes_clinic_group_id_code_key" ON "service_codes"("clinic_group_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "charges_clinic_group_id_id_key" ON "charges"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "charges_clinic_group_id_visit_id_code_source_event_id_key" ON "charges"("clinic_group_id", "visit_id", "code", "source_event_id");

-- CreateIndex
CREATE INDEX "claims_clinic_group_id_clinic_id_status_id_idx" ON "claims"("clinic_group_id", "clinic_id", "status", "id");

-- CreateIndex
CREATE INDEX "claims_clinic_group_id_visit_id_idx" ON "claims"("clinic_group_id", "visit_id");

-- CreateIndex
CREATE UNIQUE INDEX "claims_clinic_group_id_id_key" ON "claims"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "claims_clinic_group_id_replaces_claim_id_key" ON "claims"("clinic_group_id", "replaces_claim_id");

-- CreateIndex
CREATE INDEX "claim_lines_clinic_group_id_charge_id_idx" ON "claim_lines"("clinic_group_id", "charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "claim_lines_clinic_group_id_claim_id_charge_id_key" ON "claim_lines"("clinic_group_id", "claim_id", "charge_id");

-- CreateIndex
CREATE INDEX "claim_events_clinic_group_id_claim_id_id_idx" ON "claim_events"("clinic_group_id", "claim_id", "id");

-- AddForeignKey
ALTER TABLE "service_codes" ADD CONSTRAINT "service_codes_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_clinic_group_id_visit_id_fkey" FOREIGN KEY ("clinic_group_id", "visit_id") REFERENCES "visits"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_clinic_group_id_service_code_id_fkey" FOREIGN KEY ("clinic_group_id", "service_code_id") REFERENCES "service_codes"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_clinic_group_id_visit_id_fkey" FOREIGN KEY ("clinic_group_id", "visit_id") REFERENCES "visits"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_clinic_group_id_policy_id_fkey" FOREIGN KEY ("clinic_group_id", "policy_id") REFERENCES "insurance_policies"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_clinic_group_id_replaces_claim_id_fkey" FOREIGN KEY ("clinic_group_id", "replaces_claim_id") REFERENCES "claims"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_lines" ADD CONSTRAINT "claim_lines_clinic_group_id_claim_id_fkey" FOREIGN KEY ("clinic_group_id", "claim_id") REFERENCES "claims"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_lines" ADD CONSTRAINT "claim_lines_clinic_group_id_charge_id_fkey" FOREIGN KEY ("clinic_group_id", "charge_id") REFERENCES "charges"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_events" ADD CONSTRAINT "claim_events_clinic_group_id_claim_id_fkey" FOREIGN KEY ("clinic_group_id", "claim_id") REFERENCES "claims"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- Money is whole cents and never negative here. A line is at most 999 of one service at
-- 10,000.00 each, which always fits in an integer.
ALTER TABLE "service_codes"
  ADD CONSTRAINT "service_codes_unit_price" CHECK ("unit_price_cents" BETWEEN 0 AND 1000000);
ALTER TABLE "charges"
  ADD CONSTRAINT "charges_quantity" CHECK ("quantity" BETWEEN 1 AND 999),
  ADD CONSTRAINT "charges_unit_price" CHECK ("unit_price_cents" BETWEEN 0 AND 1000000),
  ADD CONSTRAINT "charges_amount" CHECK ("amount_cents" = "quantity" * "unit_price_cents"),
  -- A voided charge says when and why, and no other charge does.
  ADD CONSTRAINT "charges_voided" CHECK (
    ("status" = 'voided') = ("voided_at" IS NOT NULL) AND ("status" = 'voided') = ("voided_reason" IS NOT NULL)
  );
ALTER TABLE "claim_lines"
  ADD CONSTRAINT "claim_lines_amount" CHECK ("quantity" BETWEEN 1 AND 999 AND "amount_cents" = "quantity" * "unit_price_cents");
ALTER TABLE "claims"
  ADD CONSTRAINT "claims_amounts" CHECK (
    "billed_cents" >= 0 AND ("paid_cents" IS NULL OR "paid_cents" >= 0)
      AND ("patient_owes_cents" IS NULL OR "patient_owes_cents" >= 0)
  ),
  -- A draft has not been sent, and every other claim says when it was.
  ADD CONSTRAINT "claims_submitted_at" CHECK (("status" = 'draft') = ("submitted_at" IS NULL)),
  ADD CONSTRAINT "claims_not_its_own_correction" CHECK ("replaces_claim_id" <> "id");

-- A visit is billed once. Every further claim for it corrects an earlier one.
CREATE UNIQUE INDEX "claims_one_original_per_visit_key" ON "claims" ("clinic_group_id", "visit_id")
  WHERE "replaces_claim_id" IS NULL;

-- Billing rows are never deleted (docs/data-model.md). A charge is voided, and a claim is
-- corrected by a new one. The line of a draft is the exception: it goes when its charge is
-- voided before the claim was sent, and the charge stays to say so.
REVOKE DELETE ON "service_codes", "charges", "claims" FROM "wardline_app";
-- The history of a claim is only added to.
REVOKE UPDATE, DELETE ON "claim_events" FROM "wardline_app";
