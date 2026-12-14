-- As in every migration (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "appointment_source" AS ENUM ('staff', 'portal', 'waitlist', 'moved');

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN "source" "appointment_source";

-- The appointments that exist. One that replaced another came from a move. For the rest
-- nothing on the row says how they were booked, and the desk booked nearly all of them.
UPDATE "appointments"
SET "source" = CASE
  WHEN "rescheduled_from_id" IS NULL THEN 'staff'::"appointment_source"
  ELSE 'moved'::"appointment_source"
END;

ALTER TABLE "appointments" ALTER COLUMN "source" SET NOT NULL;

-- CreateIndex
CREATE INDEX "appointments_clinic_group_id_clinic_id_source_starts_at_idx" ON "appointments"("clinic_group_id", "clinic_id", "source", "starts_at");

-- Written by hand, because the Prisma schema cannot express it.

-- A row is `moved` exactly when it points at the appointment it replaced.
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_moved_source" CHECK (("source" = 'moved') = ("rescheduled_from_id" IS NOT NULL));
