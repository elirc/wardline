-- An address is unique per clinic group and kind of account, so that one person can be a
-- patient and a member of staff with the same address. Built without blocking writes, which
-- PostgreSQL allows only outside a transaction: this statement is alone in its file (ADR 8).
CREATE UNIQUE INDEX CONCURRENTLY "accounts_clinic_group_id_kind_email_key" ON "accounts"("clinic_group_id", "kind", "email");
