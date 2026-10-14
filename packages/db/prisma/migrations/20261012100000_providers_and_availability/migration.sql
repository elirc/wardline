-- New tables only, so nothing here waits on a busy table for long. See ADR 8.
SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "providers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "staff_member_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_availability" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "starts_local" TIME(0) NOT NULL,
    "ends_local" TIME(0) NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_availability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "availability_exceptions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "all_clinics" BOOLEAN NOT NULL DEFAULT false,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_account_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "availability_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_types" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "patient_bookable" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointment_types_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "providers_clinic_group_id_id_key" ON "providers"("clinic_group_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "providers_clinic_group_id_staff_member_id_key" ON "providers"("clinic_group_id", "staff_member_id");

-- CreateIndex
CREATE INDEX "provider_availability_clinic_group_id_provider_id_clinic_id_idx" ON "provider_availability"("clinic_group_id", "provider_id", "clinic_id", "weekday");

-- CreateIndex
CREATE INDEX "provider_availability_clinic_group_id_clinic_id_weekday_idx" ON "provider_availability"("clinic_group_id", "clinic_id", "weekday");

-- CreateIndex
CREATE INDEX "availability_exceptions_clinic_group_id_provider_id_ends_at_idx" ON "availability_exceptions"("clinic_group_id", "provider_id", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_types_clinic_group_id_id_key" ON "appointment_types"("clinic_group_id", "id");

-- AddForeignKey
ALTER TABLE "providers" ADD CONSTRAINT "providers_clinic_group_id_staff_member_id_fkey" FOREIGN KEY ("clinic_group_id", "staff_member_id") REFERENCES "staff_members"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_availability" ADD CONSTRAINT "provider_availability_clinic_group_id_provider_id_fkey" FOREIGN KEY ("clinic_group_id", "provider_id") REFERENCES "providers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_availability" ADD CONSTRAINT "provider_availability_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_clinic_group_id_provider_id_fkey" FOREIGN KEY ("clinic_group_id", "provider_id") REFERENCES "providers"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_clinic_group_id_clinic_id_fkey" FOREIGN KEY ("clinic_group_id", "clinic_id") REFERENCES "clinics"("clinic_group_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_types" ADD CONSTRAINT "appointment_types_clinic_group_id_fkey" FOREIGN KEY ("clinic_group_id") REFERENCES "clinic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything below is written by hand, because the Prisma schema cannot express it.

ALTER TABLE "provider_availability"
  ADD CONSTRAINT "provider_availability_weekday" CHECK ("weekday" BETWEEN 1 AND 7),
  -- 00:00 as the end is midnight at the end of the day.
  ADD CONSTRAINT "provider_availability_hours" CHECK ("ends_local" = '00:00' OR "starts_local" < "ends_local"),
  ADD CONSTRAINT "provider_availability_grid" CHECK (
    EXTRACT(MINUTE FROM "starts_local")::integer % 5 = 0 AND EXTRACT(MINUTE FROM "ends_local")::integer % 5 = 0
  ),
  ADD CONSTRAINT "provider_availability_capacity" CHECK ("capacity" >= 1),
  ADD CONSTRAINT "provider_availability_dates" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from");

ALTER TABLE "availability_exceptions"
  ADD CONSTRAINT "availability_exceptions_span" CHECK ("starts_at" < "ends_at");

ALTER TABLE "appointment_types"
  ADD CONSTRAINT "appointment_types_minutes" CHECK ("minutes" > 0);

-- A deleted type gives its name back.
CREATE UNIQUE INDEX "appointment_types_name_key" ON "appointment_types" ("clinic_group_id", lower("name")) WHERE "deleted_at" IS NULL;
