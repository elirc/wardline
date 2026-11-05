-- A new table only, so nothing here rewrites or scans existing rows. The foreign key to
-- "patients" takes a short lock on that table, and fails after three seconds instead of
-- queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "allergy_severity" AS ENUM ('mild', 'moderate', 'severe', 'unknown');

-- CreateEnum
CREATE TYPE "allergy_status" AS ENUM ('active', 'void', 'entered_in_error');

-- CreateTable
CREATE TABLE "allergies" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "substance" TEXT NOT NULL,
    "reaction" TEXT,
    "severity" "allergy_severity" NOT NULL,
    "status" "allergy_status" NOT NULL DEFAULT 'active',
    "recorded_by" UUID,
    "voided_by" UUID,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allergies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "allergies_clinic_group_id_patient_id_id_idx" ON "allergies"("clinic_group_id", "patient_id", "id");

-- AddForeignKey
ALTER TABLE "allergies" ADD CONSTRAINT "allergies_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A voided allergy says when and why (docs/data-model.md), and an active one says neither.
-- The table is new and empty, so the check needs no separate validation step.
ALTER TABLE "allergies" ADD CONSTRAINT "allergies_void_has_reason"
  CHECK (("status" = 'active') = ("voided_at" IS NULL) AND ("status" = 'active') = ("void_reason" IS NULL));

-- Allergies are voided, and never deleted or rewritten. The application may change only the
-- columns that voiding sets, so what was typed stays as it was typed.
REVOKE UPDATE, DELETE ON "allergies" FROM "wardline_app";
GRANT UPDATE ("status", "voided_by", "voided_at", "void_reason") ON "allergies" TO "wardline_app";
