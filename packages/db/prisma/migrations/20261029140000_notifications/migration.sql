-- One new table, so nothing here rewrites or scans existing rows. Its foreign keys take a
-- short lock on "clinic_groups" and "clinics", and fail after three seconds instead of
-- queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    "clinic_id" UUID,
    "source_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_clinic_group_id_account_id_id_idx" ON "notifications"("clinic_group_id", "account_id", "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_clinic_group_id_account_id_kind_source_key_key" ON "notifications"("clinic_group_id", "account_id", "kind", "source_key");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- Every open app counts a person's unread notifications once a minute. Rows that were read
-- are left out, so the index holds only what the count has to look at.
CREATE INDEX "notifications_unread_idx" ON "notifications" ("clinic_group_id", "account_id") WHERE "read_at" IS NULL;
