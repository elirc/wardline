-- New tables only. Their foreign keys take a short lock on "patients" and "clinic_groups",
-- and fail after three seconds instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "patient_contact_kind" AS ENUM ('phone', 'email', 'address', 'emergency');

-- CreateEnum
CREATE TYPE "insurance_priority" AS ENUM ('primary', 'secondary');

-- CreateTable
CREATE TABLE "patient_contacts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "kind" "patient_contact_kind" NOT NULL,
    "name" TEXT,
    "relationship" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "line1" TEXT,
    "line2" TEXT,
    "city" TEXT,
    "region" TEXT,
    "postal_code" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "patient_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_policies" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "member_number" TEXT NOT NULL,
    "group_number" TEXT,
    "priority" "insurance_priority" NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "insurance_policies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "patient_contacts_clinic_group_id_patient_id_idx" ON "patient_contacts"("clinic_group_id", "patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "payers_clinic_group_id_id_key" ON "payers"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payers_clinic_group_id_code_key" ON "payers"("clinic_group_id", "code");

-- CreateIndex
CREATE INDEX "insurance_policies_clinic_group_id_patient_id_idx" ON "insurance_policies"("clinic_group_id", "patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_clinic_group_id_id_key" ON "insurance_policies"("clinic_group_id", "id");

-- AddForeignKey
ALTER TABLE "patient_contacts" ADD CONSTRAINT "patient_contacts_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payers" ADD CONSTRAINT "payers_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_clinic_group_id_payer_id_fkey" FOREIGN KEY ("clinic_group_id", "payer_id") REFERENCES "payers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A patient has one contact of each kind. Removed ones stay in the table and do not count.
CREATE UNIQUE INDEX "patient_contacts_one_per_kind_key" ON "patient_contacts" ("clinic_group_id", "patient_id", "kind")
  WHERE "deleted_at" IS NULL;

ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_period_in_order" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from");
