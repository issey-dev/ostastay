-- AlterTable
ALTER TABLE "GuestRegistration" ADD COLUMN     "miraError" TEXT,
ADD COLUMN     "miraExternalId" TEXT,
ADD COLUMN     "miraId" TEXT,
ADD COLUMN     "miraPayload" JSONB,
ADD COLUMN     "miraSentAt" TIMESTAMP(3),
ADD COLUMN     "miraStatus" TEXT;

-- CreateTable
CREATE TABLE "MiraConnection" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL DEFAULT 'https://api-uat.mgis.gov.mv',
    "apiKey" TEXT,
    "autoSend" BOOLEAN NOT NULL DEFAULT false,
    "sendFrom" TIMESTAMP(3),
    "lastTestAt" TIMESTAMP(3),
    "lastTestOk" BOOLEAN,
    "lastTestMessage" TEXT,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncSummary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MiraConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiraCancellation" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "miraId" TEXT,
    "externalId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MiraCancellation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MiraConnection_propertyId_key" ON "MiraConnection"("propertyId");

-- CreateIndex
CREATE INDEX "MiraCancellation_propertyId_doneAt_idx" ON "MiraCancellation"("propertyId", "doneAt");

-- AddForeignKey
ALTER TABLE "MiraConnection" ADD CONSTRAINT "MiraConnection_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiraCancellation" ADD CONSTRAINT "MiraCancellation_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;
