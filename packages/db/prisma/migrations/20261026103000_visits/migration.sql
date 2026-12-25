-- Two new tables, so nothing here rewrites or scans existing rows. Their foreign keys take a
-- short lock on "patients", "appointments", "clinics" and "providers", and fail after three
-- seconds instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "visit_status" AS ENUM ('open', 'completed');

-- CreateEnum
CREATE TYPE "visit_note_kind" AS ENUM ('intake', 'progress', 'procedure');

-- CreateEnum
CREATE TYPE "visit_note_status" AS ENUM ('draft', 'signed');

-- CreateTable
CREATE TABLE "visits" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "status" "visit_status" NOT NULL DEFAULT 'open',
    "service_codes" JSONB NOT NULL DEFAULT '[]',
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opened_by_account_id" UUID,
    "completed_at" TIMESTAMPTZ(3),
    "completed_by_account_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_notes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "kind" "visit_note_kind" NOT NULL,
    "body" TEXT NOT NULL,
    "status" "visit_note_status" NOT NULL DEFAULT 'draft',
    "author_account_id" UUID NOT NULL,
    "signed_at" TIMESTAMPTZ(3),
    "amends_note_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "visit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "visits_clinic_group_id_patient_id_id_idx" ON "visits"("clinic_group_id", "patient_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "visits_clinic_group_id_id_key" ON "visits"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "visits_clinic_group_id_appointment_id_key" ON "visits"("clinic_group_id", "appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "visits_clinic_group_id_id_patient_id_clinic_id_key" ON "visits"("clinic_group_id", "id", "patient_id", "clinic_id");

-- CreateIndex
CREATE INDEX "visit_notes_clinic_group_id_visit_id_id_idx" ON "visit_notes"("clinic_group_id", "visit_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "visit_notes_clinic_group_id_id_key" ON "visit_notes"("clinic_group_id", "id");

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_clinic_group_id_appointment_id_fkey" FOREIGN KEY ("clinic_group_id", "appointment_id") REFERENCES "appointments"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_clinic_group_id_provider_id_fkey" FOREIGN KEY ("clinic_group_id", "provider_id") REFERENCES "providers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_notes" ADD CONSTRAINT "visit_notes_clinic_group_id_visit_id_fkey" FOREIGN KEY ("clinic_group_id", "visit_id") REFERENCES "visits"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_notes" ADD CONSTRAINT "visit_notes_clinic_group_id_amends_note_id_fkey" FOREIGN KEY ("clinic_group_id", "amends_note_id") REFERENCES "visit_notes"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A visit has a moment of completion exactly when it is completed, and a note has a moment of
-- signing exactly when it is signed.
ALTER TABLE "visits"
  ADD CONSTRAINT "visits_completed_at" CHECK (("status" = 'completed') = ("completed_at" IS NOT NULL)),
  ADD CONSTRAINT "visits_service_codes" CHECK (jsonb_typeof("service_codes") = 'array');
ALTER TABLE "visit_notes"
  ADD CONSTRAINT "visit_notes_signed_at" CHECK (("status" = 'signed') = ("signed_at" IS NOT NULL));

-- A signed note never changes (docs/data-model.md). Its author adds a note that amends it.
-- The rule is here and not only in the service, so that no later code path can forget it.
CREATE FUNCTION "visit_notes_keep_signed"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'signed' THEN
    RAISE EXCEPTION 'A signed visit note cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "visit_notes_keep_signed" BEFORE UPDATE ON "visit_notes"
  FOR EACH ROW EXECUTE FUNCTION "visit_notes_keep_signed"();

-- Clinical rows are never deleted. The application's role cannot remove a visit or a note.
REVOKE DELETE ON "visits", "visit_notes" FROM "wardline_app";
