-- Two new tables, so nothing here rewrites or scans existing rows. Their foreign keys take a
-- short lock on "appointments" and "patients", and fail after three seconds instead of
-- queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "message_channel" AS ENUM ('email', 'sms');

-- CreateEnum
CREATE TYPE "reminder_lead" AS ENUM ('day_before', 'two_hours');

-- CreateEnum
CREATE TYPE "reminder_status" AS ENUM ('pending', 'sent', 'cancelled', 'skipped', 'failed');

-- CreateEnum
CREATE TYPE "delivery_status" AS ENUM ('sent', 'failed');

-- CreateTable
CREATE TABLE "reminders" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "channel" "message_channel" NOT NULL,
    "lead" "reminder_lead" NOT NULL,
    "send_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "reminder_status" NOT NULL DEFAULT 'pending',
    "skipped_reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_deliveries" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "reminder_id" UUID,
    "channel" "message_channel" NOT NULL,
    "status" "delivery_status" NOT NULL,
    "attempt" INTEGER NOT NULL,
    "failure" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reminders_clinic_group_id_id_key" ON "reminders"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reminders_clinic_group_id_appointment_id_channel_lead_key" ON "reminders"("clinic_group_id", "appointment_id", "channel", "lead");

-- CreateIndex
CREATE INDEX "message_deliveries_clinic_group_id_patient_id_created_at_idx" ON "message_deliveries"("clinic_group_id", "patient_id", "created_at");

-- CreateIndex
CREATE INDEX "message_deliveries_clinic_group_id_reminder_id_idx" ON "message_deliveries"("clinic_group_id", "reminder_id");

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_clinic_group_id_appointment_id_fkey" FOREIGN KEY ("clinic_group_id", "appointment_id") REFERENCES "appointments"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_deliveries" ADD CONSTRAINT "message_deliveries_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_deliveries" ADD CONSTRAINT "message_deliveries_clinic_group_id_reminder_id_fkey" FOREIGN KEY ("clinic_group_id", "reminder_id") REFERENCES "reminders"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

ALTER TABLE "reminders"
  ADD CONSTRAINT "reminders_skipped_reason" CHECK (("status" = 'skipped') = ("skipped_reason" IS NOT NULL)),
  ADD CONSTRAINT "reminders_attempts" CHECK ("attempts" >= 0);

-- What the sending job looks for every minute, across all groups. Rows that were sent or
-- dropped are left out, so the index stays as small as the work that is waiting. The condition
-- is repeated in reminders.sql.ts, and the index is used only while the two stay the same.
CREATE INDEX "reminders_due_idx" ON "reminders" ("send_at", "id") WHERE "status" = 'pending';

-- A delivery says what was sent and when. The application adds rows and reads them, and
-- cannot change one afterwards.
REVOKE UPDATE, DELETE ON "message_deliveries" FROM "wardline_app";
