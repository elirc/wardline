-- New tables only. Their foreign keys take a short lock on "patients" and "staff_members",
-- and fail after three seconds instead of queueing traffic behind them (ADR 8).
SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "break_glass_grants" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "reason_text" TEXT NOT NULL,
    "granted_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "reviewed_by" UUID,
    "review_outcome" TEXT,

    CONSTRAINT "break_glass_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "care_team_members" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "staff_member_id" UUID NOT NULL,
    "added_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,

    CONSTRAINT "care_team_members_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "break_glass_grants_holder_idx" ON "break_glass_grants"("clinic_group_id", "account_id", "patient_id", "expires_at" DESC);

-- CreateIndex
CREATE INDEX "care_team_members_patient_idx" ON "care_team_members"("clinic_group_id", "patient_id", "staff_member_id");

-- AddForeignKey
ALTER TABLE "break_glass_grants" ADD CONSTRAINT "break_glass_grants_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_team_members" ADD CONSTRAINT "care_team_members_clinic_group_id_patient_id_fkey" FOREIGN KEY ("clinic_group_id", "patient_id") REFERENCES "patients"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_team_members" ADD CONSTRAINT "care_team_members_clinic_group_id_staff_member_id_fkey" FOREIGN KEY ("clinic_group_id", "staff_member_id") REFERENCES "staff_members"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

-- A grant says who reached whom, why and until when. The application's role can add one
-- and record its review. It cannot lengthen a grant, change its reason or remove it.
REVOKE UPDATE, DELETE ON "break_glass_grants" FROM "wardline_app";
GRANT UPDATE ("reviewed_by", "review_outcome") ON "break_glass_grants" TO "wardline_app";

-- Rule 2 of break-glass (docs/permissions-matrix.md), for whoever inserts a grant next.
ALTER TABLE "break_glass_grants" ADD CONSTRAINT "break_glass_grants_at_most_an_hour"
  CHECK ("expires_at" > "granted_at" AND "expires_at" <= "granted_at" + INTERVAL '60 minutes');

-- Somebody is on a care team once. Adding them again while they are on it does nothing.
CREATE UNIQUE INDEX "care_team_members_one_open_row" ON "care_team_members"
  ("clinic_group_id", "patient_id", "staff_member_id") WHERE "removed_at" IS NULL;
