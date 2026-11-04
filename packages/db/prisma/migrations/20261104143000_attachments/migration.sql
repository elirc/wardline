-- A new table only, so nothing here rewrites or scans existing rows. The foreign key to
-- "patients" takes a short lock on that table, and fails after three seconds instead of
-- queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "attachment_status" AS ENUM ('active', 'void');

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "status" "attachment_status" NOT NULL DEFAULT 'active',
    "uploaded_by" UUID,
    "voided_by" UUID,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attachments_clinic_group_id_patient_id_id_idx" ON "attachments"("clinic_group_id", "patient_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_clinic_group_id_storage_key_key" ON "attachments"("clinic_group_id", "storage_key");

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A voided attachment says when and why (docs/data-model.md), and an active one says neither.
-- The table is new and empty, so the check needs no separate validation step.
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_void_has_reason"
  CHECK (("status" = 'active') = ("voided_at" IS NULL) AND ("status" = 'active') = ("void_reason" IS NULL));

-- Attachments are voided and never deleted.
REVOKE DELETE ON "attachments" FROM "wardline_app";
