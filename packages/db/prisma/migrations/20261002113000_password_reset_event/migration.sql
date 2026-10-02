-- A blocked migration fails instead of queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- Expand only: a nullable column without a default, which old code ignores. Rows made before
-- this have no event.
ALTER TABLE "password_resets" ADD COLUMN "event_id" UUID;
