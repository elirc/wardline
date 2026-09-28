-- New tables only, so nothing here rewrites or scans existing rows. The foreign keys to
-- "accounts" and "clinics" take a short lock on those tables, and fail after three seconds
-- instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- Name search matches parts of a name, which needs trigrams.
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- CreateEnum
CREATE TYPE "patient_status" AS ENUM ('active', 'inactive');

-- CreateEnum
CREATE TYPE "patient_sex" AS ENUM ('female', 'male', 'other', 'unknown');

-- CreateTable
CREATE TABLE "patients" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "record_number" TEXT NOT NULL,
    "given_name" TEXT NOT NULL,
    "family_name" TEXT NOT NULL,
    "preferred_name" TEXT,
    "date_of_birth" DATE NOT NULL,
    "sex" "patient_sex" NOT NULL,
    "language" TEXT NOT NULL,
    "status" "patient_status" NOT NULL DEFAULT 'active',
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "account_id" UUID,
    "merged_into_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "patients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_clinics" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_clinics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_record_versions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "field_group" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "changed_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_record_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "patients_clinic_group_id_date_of_birth_idx" ON "patients"("clinic_group_id", "date_of_birth");

-- CreateIndex
CREATE UNIQUE INDEX "patients_clinic_group_id_id_key" ON "patients"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "patients_clinic_group_id_record_number_key" ON "patients"("clinic_group_id", "record_number");

-- CreateIndex
CREATE UNIQUE INDEX "patients_clinic_group_id_account_id_key" ON "patients"("clinic_group_id", "account_id");

-- CreateIndex
CREATE INDEX "patient_clinics_clinic_group_id_clinic_id_idx" ON "patient_clinics"("clinic_group_id", "clinic_id");

-- CreateIndex
CREATE UNIQUE INDEX "patient_clinics_clinic_group_id_patient_id_clinic_id_key" ON "patient_clinics"("clinic_group_id", "patient_id", "clinic_id");

-- CreateIndex
CREATE INDEX "patient_record_versions_clinic_group_id_patient_id_id_idx" ON "patient_record_versions"("clinic_group_id", "patient_id", "id");

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_clinic_group_id_account_id_fkey" FOREIGN KEY ("clinic_group_id", "account_id") REFERENCES "accounts"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_clinic_group_id_merged_into_id_fkey" FOREIGN KEY ("clinic_group_id", "merged_into_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_clinics" ADD CONSTRAINT "patient_clinics_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_clinics" ADD CONSTRAINT "patient_clinics_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_record_versions" ADD CONSTRAINT "patient_record_versions_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- Patient by name (docs/data-model.md). The expression is repeated in patients.sql.ts, and
-- the index is used only while the two stay the same.
CREATE INDEX "patients_name_trgm_idx" ON "patients"
  USING gin ((lower("given_name" || ' ' || coalesce("preferred_name", '') || ' ' || "family_name")) gin_trgm_ops);

-- History rows are only ever added. The application's role cannot rewrite what a record said.
REVOKE UPDATE, DELETE ON "patient_record_versions" FROM "wardline_app";
