-- Two new tables, so nothing here rewrites or scans existing rows. The foreign keys take a
-- short lock on "patients" and "clinics", and fail after three seconds instead of queueing
-- traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "message_thread_status" AS ENUM ('open', 'closed');

-- CreateEnum
CREATE TYPE "message_sender" AS ENUM ('patient', 'care_team');

-- CreateTable
CREATE TABLE "message_threads" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "message_thread_status" NOT NULL DEFAULT 'open',
    "from_patient" INTEGER NOT NULL DEFAULT 0,
    "from_care_team" INTEGER NOT NULL DEFAULT 0,
    "seen_by_patient" INTEGER NOT NULL DEFAULT 0,
    "seen_by_care_team" INTEGER NOT NULL DEFAULT 0,
    "last_message_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_account_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "thread_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "sender" "message_sender" NOT NULL,
    "sender_account_id" UUID,
    "body" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "message_threads_patient_idx" ON "message_threads"("clinic_group_id", "patient_id", "last_message_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "message_threads_clinic_idx" ON "message_threads"("clinic_group_id", "clinic_id", "last_message_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "message_threads_clinic_group_id_id_key" ON "message_threads"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_clinic_group_id_thread_id_position_key" ON "messages"("clinic_group_id", "thread_id", "position");

-- AddForeignKey
ALTER TABLE "message_threads" ADD CONSTRAINT "message_threads_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_threads" ADD CONSTRAINT "message_threads_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_clinic_group_id_thread_id_fkey" FOREIGN KEY ("clinic_group_id", "thread_id") REFERENCES "message_threads"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- What is unread is a difference of these counters, so none of them may run ahead of the
-- messages it counts. A closed thread says when it was closed, and an open one does not.
ALTER TABLE "message_threads"
  ADD CONSTRAINT "message_threads_seen" CHECK (
    "seen_by_patient" BETWEEN 0 AND "from_care_team" AND "seen_by_care_team" BETWEEN 0 AND "from_patient"
  ),
  ADD CONSTRAINT "message_threads_closed_at" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL));

ALTER TABLE "messages" ADD CONSTRAINT "messages_position" CHECK ("position" >= 1);

-- A message stays as it was sent. The application's role cannot rewrite or remove one.
REVOKE UPDATE, DELETE ON "messages" FROM "wardline_app";
