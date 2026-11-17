-- A blocked migration fails instead of queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- Expand only: a nullable column without a default. PostgreSQL adds it to the parent and to
-- every monthly partition in the catalogue alone, so no partition is rewritten.
-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN     "consent_id" UUID;
