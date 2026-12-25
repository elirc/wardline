-- Two new tables, so nothing here rewrites or scans existing rows. Their foreign keys take a
-- short lock on "patients", "clinics", "providers", "appointment_types" and "appointments",
-- and fail after three seconds instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "waitlist_offer_status" AS ENUM ('offered', 'accepted', 'declined', 'expired', 'withdrawn');

-- CreateTable
CREATE TABLE "waitlist_entries" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "provider_id" UUID,
    "earliest" DATE NOT NULL,
    "latest" DATE NOT NULL,
    "created_by_account_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waitlist_offers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "waitlist_offer_status" NOT NULL DEFAULT 'offered',
    "appointment_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "waitlist_offers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "waitlist_entries_clinic_group_id_clinic_id_created_at_idx" ON "waitlist_entries"("clinic_group_id", "clinic_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "waitlist_entries_clinic_group_id_id_key" ON "waitlist_entries"("clinic_group_id", "id");

-- CreateIndex
CREATE INDEX "waitlist_offers_clinic_group_id_entry_id_idx" ON "waitlist_offers"("clinic_group_id", "entry_id");

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_clinic_group_id_type_id_fkey" FOREIGN KEY ("clinic_group_id", "type_id") REFERENCES "appointment_types"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_clinic_group_id_provider_id_fkey" FOREIGN KEY ("clinic_group_id", "provider_id") REFERENCES "providers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_clinic_group_id_entry_id_fkey" FOREIGN KEY ("clinic_group_id", "entry_id") REFERENCES "waitlist_entries"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_clinic_group_id_provider_id_fkey" FOREIGN KEY ("clinic_group_id", "provider_id") REFERENCES "providers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_clinic_group_id_appointment_id_fkey" FOREIGN KEY ("clinic_group_id", "appointment_id") REFERENCES "appointments"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

ALTER TABLE "waitlist_entries"
  ADD CONSTRAINT "waitlist_entries_dates" CHECK ("earliest" <= "latest");

ALTER TABLE "waitlist_offers"
  ADD CONSTRAINT "waitlist_offers_span" CHECK ("starts_at" < "ends_at"),
  ADD CONSTRAINT "waitlist_offers_appointment" CHECK ("appointment_id" IS NULL OR "status" = 'accepted');

-- A patient waits once for a type at a clinic.
CREATE UNIQUE INDEX "waitlist_entries_waiting_key" ON "waitlist_entries" ("clinic_group_id", "patient_id", "clinic_id", "type_id") WHERE "deleted_at" IS NULL;

-- One open offer for a slot, and one for an entry. Two people are never told that the same
-- place is theirs, and nobody holds two places at once.
CREATE UNIQUE INDEX "waitlist_offers_open_slot_key" ON "waitlist_offers" ("clinic_group_id", "provider_id", "starts_at") WHERE "status" = 'offered';
CREATE UNIQUE INDEX "waitlist_offers_open_entry_key" ON "waitlist_offers" ("clinic_group_id", "entry_id") WHERE "status" = 'offered';

-- What the job that expires offers reads, across every clinic group.
CREATE INDEX "waitlist_offers_due_idx" ON "waitlist_offers" ("expires_at") WHERE "status" = 'offered';
