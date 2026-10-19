-- One new table, so nothing here rewrites or scans existing rows. Its foreign keys take a
-- short lock on "patients", "clinics", "providers" and "appointment_types", and fail after
-- three seconds instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "appointment_status" AS ENUM ('booked', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show');

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "appointment_status" NOT NULL DEFAULT 'booked',
    "rescheduled_from_id" UUID,
    "cancelled_reason" TEXT,
    "booked_by_account_id" UUID,
    "idempotency_key" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "appointments_clinic_group_id_clinic_id_starts_at_idx" ON "appointments"("clinic_group_id", "clinic_id", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_clinic_group_id_id_key" ON "appointments"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_clinic_group_id_rescheduled_from_id_key" ON "appointments"("clinic_group_id", "rescheduled_from_id");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_idempotency_key" ON "appointments"("clinic_group_id", "booked_by_account_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_group_id_provider_id_fkey" FOREIGN KEY ("clinic_group_id", "provider_id") REFERENCES "providers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_group_id_type_id_fkey" FOREIGN KEY ("clinic_group_id", "type_id") REFERENCES "appointment_types"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_group_id_rescheduled_from_id_fkey" FOREIGN KEY ("clinic_group_id", "rescheduled_from_id") REFERENCES "appointments"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- No appointment is longer than a day. Looking for overlaps relies on it: a row that started
-- more than a day before a slot cannot reach into it, so the search starts there.
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_span" CHECK ("starts_at" < "ends_at" AND "ends_at" - "starts_at" <= interval '24 hours'),
  ADD CONSTRAINT "appointments_cancelled_reason" CHECK (("status" = 'cancelled') = ("cancelled_reason" IS NOT NULL));

-- A provider's overlapping bookings (docs/data-model.md). Cancelled rows hold no place, so
-- they are left out. The condition is repeated in scheduling.sql.ts, and the index is used
-- only while the two stay the same.
CREATE INDEX "appointments_provider_active_idx" ON "appointments" ("clinic_group_id", "provider_id", "starts_at") WHERE "status" <> 'cancelled';
