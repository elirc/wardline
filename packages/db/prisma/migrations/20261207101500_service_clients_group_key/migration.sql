-- Alone in its migration, because PostgreSQL builds an index concurrently only outside a
-- transaction (ADR 8). The keys of a client point at it through this pair of columns.
CREATE UNIQUE INDEX CONCURRENTLY "service_clients_clinic_group_id_id_key" ON "service_clients"("clinic_group_id", "id");
