-- A new table, so nothing waits behind this. The timeout is the rule for every migration (ADR 8).
SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "partner" TEXT NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "webhook_deliveries_processed_at_next_attempt_at_idx" ON "webhook_deliveries"("processed_at", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_partner_delivery_id_key" ON "webhook_deliveries"("partner", "delivery_id");
