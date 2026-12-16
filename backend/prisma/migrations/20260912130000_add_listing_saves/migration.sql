-- Profiles (user, band or venue) saving a listing to come back to later.

-- CreateTable
CREATE TABLE "ListingSave" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "saverType" TEXT NOT NULL,
    "saverId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListingSave_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ListingSave_saverType_saverId_createdAt_idx" ON "ListingSave"("saverType", "saverId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ListingSave_listingId_saverType_saverId_key" ON "ListingSave"("listingId", "saverType", "saverId");
