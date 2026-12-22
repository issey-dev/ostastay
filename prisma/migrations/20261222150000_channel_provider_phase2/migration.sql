-- Channel providers, Phase 2 (CHANNEL_PROVIDERS_PLAN.md). Adds only: no row is changed and no
-- column is dropped. Existing token columns stay in use until the app has rewritten each
-- connection's credentials into the new column (it cannot be done here: they are encrypted
-- with a key the database does not have).

-- AlterTable
ALTER TABLE "ChannelConnection" ADD COLUMN "accountId" TEXT,
ADD COLUMN "credentials" TEXT,
ADD COLUMN "webhookSecret" TEXT;

-- AlterTable
ALTER TABLE "ChannelInboundBooking" ADD COLUMN "externalRatePlanId" TEXT,
ADD COLUMN "externalVersion" INTEGER,
ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'OTA';

-- One of our rate plans may now map to one external rate per room type. NULLS NOT DISTINCT
-- (PostgreSQL 15+) keeps the old rule for a mapping with no room type: at most one per plan.
ALTER TABLE "ChannelRatePlanMap" ADD COLUMN "roomTypeId" TEXT;
CREATE UNIQUE INDEX "ChannelRatePlanMap_ratePlanId_roomTypeId_key" ON "ChannelRatePlanMap"("ratePlanId", "roomTypeId") NULLS NOT DISTINCT;
DROP INDEX "ChannelRatePlanMap_ratePlanId_key";
CREATE INDEX "ChannelRatePlanMap_roomTypeId_idx" ON "ChannelRatePlanMap"("roomTypeId");
ALTER TABLE "ChannelRatePlanMap" ADD CONSTRAINT "ChannelRatePlanMap_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "RoomType"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "ChannelProviderAccount" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "credentials" TEXT NOT NULL,
    "webhookSecret" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelProviderAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChannelProviderAccount_provider_name_key" ON "ChannelProviderAccount"("provider", "name");
ALTER TABLE "ChannelConnection" ADD CONSTRAINT "ChannelConnection_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "ChannelProviderAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "ChannelPushBatch" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "providerRef" TEXT,
    "state" TEXT NOT NULL,
    "refusedSummary" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedAt" TIMESTAMP(3),

    CONSTRAINT "ChannelPushBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChannelPushBatch_connectionId_sentAt_idx" ON "ChannelPushBatch"("connectionId", "sentAt");
CREATE INDEX "ChannelPushBatch_state_idx" ON "ChannelPushBatch"("state");
ALTER TABLE "ChannelPushBatch" ADD CONSTRAINT "ChannelPushBatch_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ChannelConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
