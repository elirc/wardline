-- CreateEnum
CREATE TYPE "clinic_status" AS ENUM ('active', 'closed');

-- CreateEnum
CREATE TYPE "staff_status" AS ENUM ('active', 'left');

-- CreateEnum
CREATE TYPE "staff_role" AS ENUM ('physician', 'nurse', 'front_desk', 'billing', 'clinic_admin');

-- CreateEnum
CREATE TYPE "account_kind" AS ENUM ('staff', 'patient', 'operator');

-- CreateEnum
CREATE TYPE "account_status" AS ENUM ('invited', 'active', 'disabled');

-- CreateEnum
CREATE TYPE "audit_outcome" AS ENUM ('allowed', 'denied');

-- CreateTable
CREATE TABLE "clinic_groups" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "clinic_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinics" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "time_zone" TEXT NOT NULL,
    "phone" TEXT,
    "address_line" TEXT,
    "city" TEXT,
    "region" TEXT,
    "postal_code" TEXT,
    "status" "clinic_status" NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "clinics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_members" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "given_name" TEXT NOT NULL,
    "family_name" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "status" "staff_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_assignments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "staff_member_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "role" "staff_role" NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "kind" "account_kind" NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT,
    "status" "account_status" NOT NULL DEFAULT 'invited',
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "mfa_verified_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_factors" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "code_hash" TEXT,
    "code_expires_at" TIMESTAMPTZ(3),
    "attempts_left" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_factors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_resets" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_clients" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "permissions" TEXT[],
    "revoked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "type" TEXT NOT NULL,
    "clinic_group_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_events" (
    "consumer" TEXT NOT NULL,
    "event_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("consumer","event_id")
);

-- CreateTable
CREATE TABLE "feature_flags" (
    "clinic_group_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("clinic_group_id","key")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clinic_group_id" UUID NOT NULL,
    "actor_account_id" UUID,
    "actor_kind" TEXT NOT NULL,
    "actor_roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "session_id" UUID,
    "clinic_id" UUID,
    "patient_id" UUID,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID,
    "resource_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "field_groups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "break_glass_grant_id" UUID,
    "outcome" "audit_outcome" NOT NULL DEFAULT 'allowed',
    "request_id" TEXT,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id","occurred_at")
) PARTITION BY RANGE ("occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "clinic_groups_slug_key" ON "clinic_groups"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "clinics_clinic_group_id_id_key" ON "clinics"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "clinics_clinic_group_id_name_key" ON "clinics"("clinic_group_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "staff_members_clinic_group_id_id_key" ON "staff_members"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_members_clinic_group_id_account_id_key" ON "staff_members"("clinic_group_id", "account_id");

-- CreateIndex
CREATE INDEX "staff_assignments_clinic_group_id_clinic_id_idx" ON "staff_assignments"("clinic_group_id", "clinic_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_assignments_clinic_group_id_staff_member_id_clinic_id_key" ON "staff_assignments"("clinic_group_id", "staff_member_id", "clinic_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_clinic_group_id_id_key" ON "accounts"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_clinic_group_id_email_key" ON "accounts"("clinic_group_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_account_id_idx" ON "sessions"("account_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_factors_clinic_group_id_account_id_key" ON "mfa_factors"("clinic_group_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_token_hash_key" ON "password_resets"("token_hash");

-- CreateIndex
CREATE INDEX "password_resets_clinic_group_id_account_id_idx" ON "password_resets"("clinic_group_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_clients_key_hash_key" ON "service_clients"("key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "service_clients_clinic_group_id_name_key" ON "service_clients"("clinic_group_id", "name");

-- CreateIndex
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");

-- CreateIndex
CREATE INDEX "audit_events_clinic_group_id_patient_id_occurred_at_idx" ON "audit_events"("clinic_group_id", "patient_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_clinic_group_id_actor_account_id_occurred_at_idx" ON "audit_events"("clinic_group_id", "actor_account_id", "occurred_at" DESC);

-- AddForeignKey
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_clinic_group_id_account_id_fkey" FOREIGN KEY ("clinic_group_id", "account_id") REFERENCES "accounts"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_assignments" ADD CONSTRAINT "staff_assignments_clinic_group_id_staff_member_id_fkey" FOREIGN KEY ("clinic_group_id", "staff_member_id") REFERENCES "staff_members"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_assignments" ADD CONSTRAINT "staff_assignments_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mfa_factors" ADD CONSTRAINT "mfa_factors_clinic_group_id_account_id_fkey" FOREIGN KEY ("clinic_group_id", "account_id") REFERENCES "accounts"("clinic_group_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_clinic_group_id_account_id_fkey" FOREIGN KEY ("clinic_group_id", "account_id") REFERENCES "accounts"("clinic_group_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_clients" ADD CONSTRAINT "service_clients_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flags" ADD CONSTRAINT "feature_flags_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

ALTER TABLE "accounts" ADD CONSTRAINT "accounts_email_lower_case" CHECK ("email" = lower("email"));

CREATE INDEX "outbox_events_waiting_idx" ON "outbox_events" ("occurred_at", "id") WHERE "published_at" IS NULL;

-- Audit partitions live in their own schema, so Prisma does not take them for tables that are
-- missing from its schema.
CREATE SCHEMA "audit";

-- Catches rows outside every monthly partition. It should stay empty.
CREATE TABLE "audit"."audit_events_default" PARTITION OF "audit_events" DEFAULT;

-- Runs with the owner's rights, so the worker can call it without being able to create tables.
-- Months are cut in UTC whatever the time zone of the session. Without the cast to TIMESTAMP,
-- date_trunc would use the session's zone, and months around a clock change would overlap.
CREATE FUNCTION "ensure_audit_partitions"("first_month" DATE, "months" INTEGER) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  month_start TIMESTAMP;
BEGIN
  FOR n IN 0 .. months - 1 LOOP
    month_start := date_trunc('month', first_month::TIMESTAMP) + make_interval(months => n);
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS audit.%I PARTITION OF public.audit_events FOR VALUES FROM (%L) TO (%L)',
      'audit_events_' || to_char(month_start, 'YYYY_MM'),
      month_start AT TIME ZONE 'UTC',
      (month_start + INTERVAL '1 month') AT TIME ZONE 'UTC'
    );
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION "ensure_audit_partitions"(DATE, INTEGER) FROM PUBLIC;

SELECT "ensure_audit_partitions"('2024-01-01', 48);

-- The application connects as this role. It cannot create tables or change audit rows. Each
-- environment gives it a password, see docker/postgres.
DO $$
BEGIN
  CREATE ROLE "wardline_app" NOLOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;
GRANT USAGE ON SCHEMA "public" TO "wardline_app";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "wardline_app";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "wardline_app";
REVOKE UPDATE, DELETE ON "audit_events" FROM "wardline_app";
-- Prisma's own table is missing in the scratch database that checks for drift.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON "_prisma_migrations" FROM "wardline_app";
  END IF;
END
$$;
GRANT EXECUTE ON FUNCTION "ensure_audit_partitions"(DATE, INTEGER) TO "wardline_app";
