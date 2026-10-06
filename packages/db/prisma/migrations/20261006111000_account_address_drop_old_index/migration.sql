-- A blocked migration fails instead of queueing traffic behind it (ADR 8).
SET lock_timeout = '3s';

-- The index from the migration before this one now keeps addresses unique. Sign-in already
-- picks the account by kind, so no code depends on one address meaning one account.
DROP INDEX "accounts_clinic_group_id_email_key";
