-- A new table only. Its foreign key takes a short lock on "patients", and fails after three
-- seconds instead of queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "consent_kind" AS ENUM ('treatment', 'group_sharing', 'email', 'sms');

-- CreateEnum
CREATE TYPE "consent_status" AS ENUM ('given', 'withdrawn');

-- CreateTable
CREATE TABLE "consents" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "kind" "consent_kind" NOT NULL,
    "status" "consent_status" NOT NULL,
    "effective_at" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "recorded_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "consents_clinic_group_id_patient_id_kind_effective_at_id_idx" ON "consents"("clinic_group_id", "patient_id", "kind", "effective_at" DESC, "id" DESC);

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A consent is withdrawn by adding a row. The application's role cannot rewrite or remove
-- what a patient said before.
REVOKE UPDATE, DELETE ON "consents" FROM "wardline_app";
