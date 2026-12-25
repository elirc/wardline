-- One new table, so nothing here rewrites or scans existing rows. Its foreign key takes a
-- short lock on "clinics", and fails after three seconds instead of queueing traffic behind
-- it (ADR 8). No rows are added here: the nightly job fills the table.
SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "report_clinic_days" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "available_minutes" INTEGER NOT NULL,
    "booked_minutes" INTEGER NOT NULL,
    "appointment_count" INTEGER NOT NULL,
    "open_count" INTEGER NOT NULL,
    "completed_count" INTEGER NOT NULL,
    "cancelled_count" INTEGER NOT NULL,
    "no_show_count" INTEGER NOT NULL,

    CONSTRAINT "report_clinic_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "report_clinic_days_clinic_group_id_clinic_id_local_date_key" ON "report_clinic_days"("clinic_group_id", "clinic_id", "local_date");

-- AddForeignKey
ALTER TABLE "report_clinic_days" ADD CONSTRAINT "report_clinic_days_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- Rates are worked out from these numbers when the report is read. None of them can be
-- negative. Every appointment that held a place is open, missed or attended, and the
-- attended ones are what is left of the count, some of them completed.
ALTER TABLE "report_clinic_days"
  ADD CONSTRAINT "report_clinic_days_minutes" CHECK ("available_minutes" >= 0 AND "booked_minutes" >= 0),
  ADD CONSTRAINT "report_clinic_days_counts" CHECK (
    "open_count" >= 0 AND "completed_count" >= 0 AND "cancelled_count" >= 0 AND "no_show_count" >= 0
    AND "open_count" + "completed_count" + "no_show_count" <= "appointment_count"
  );
