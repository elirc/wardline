-- A blocked migration fails instead of queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "service_client_keys" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clinic_group_id" UUID NOT NULL,
    "service_client_id" UUID NOT NULL,
    "key_hash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_client_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_client_keys_key_hash_key" ON "service_client_keys"("key_hash");

-- CreateIndex
CREATE INDEX "service_client_keys_clinic_group_id_service_client_id_idx" ON "service_client_keys"("clinic_group_id", "service_client_id");

-- AddForeignKey
ALTER TABLE "service_client_keys" ADD CONSTRAINT "service_client_keys_clinic_group_id_service_client_id_fkey" FOREIGN KEY ("clinic_group_id", "service_client_id") REFERENCES "service_clients"("clinic_group_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The key moves to its own table, so that a client can hold the old and the new one while it
-- is being replaced. No release has read or written these two columns: until now nothing
-- could create a service client. That is why they go at once, without the usual wait.
DROP INDEX "service_clients_key_hash_key";
ALTER TABLE "service_clients" DROP COLUMN "key_hash", DROP COLUMN "last_used_at";

-- Expand only: a nullable column without a default, which old code ignores. On a partitioned
-- table it reaches every month at once, and rewrites none of them.
ALTER TABLE "audit_events" ADD COLUMN "actor_client_id" UUID;
