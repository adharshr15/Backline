-- Show reposts move from three implicit many-to-many joins to one timestamped
-- table, so the Home feed can order a show by when it was reposted.

-- CreateTable
CREATE TABLE "ShowRepost" (
    "id" TEXT NOT NULL,
    "showId" TEXT NOT NULL,
    "reposterType" TEXT NOT NULL,
    "reposterId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShowRepost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShowRepost_reposterType_reposterId_createdAt_idx" ON "ShowRepost"("reposterType", "reposterId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShowRepost_showId_reposterType_reposterId_key" ON "ShowRepost"("showId", "reposterType", "reposterId");

-- Backfill. The old joins never recorded when a repost happened, so existing
-- reposts take the show's own createdAt rather than all landing at the top of
-- every feed as "just reposted". Implicit join columns: "A" is the model whose
-- name sorts first (Band < Show < User < Venue).
INSERT INTO "ShowRepost" ("id", "showId", "reposterType", "reposterId", "createdAt")
SELECT 'rp_' || md5('USER:' || r."A" || ':' || r."B"), r."A", 'USER', r."B", s."createdAt"
FROM "_showRepostedByUser" r
JOIN "Show" s ON s."id" = r."A";

INSERT INTO "ShowRepost" ("id", "showId", "reposterType", "reposterId", "createdAt")
SELECT 'rp_' || md5('BAND:' || r."B" || ':' || r."A"), r."B", 'BAND', r."A", s."createdAt"
FROM "_showRepostedByBand" r
JOIN "Show" s ON s."id" = r."B";

INSERT INTO "ShowRepost" ("id", "showId", "reposterType", "reposterId", "createdAt")
SELECT 'rp_' || md5('VENUE:' || r."A" || ':' || r."B"), r."A", 'VENUE', r."B", s."createdAt"
FROM "_showRepostedByVenue" r
JOIN "Show" s ON s."id" = r."A";

-- DropTable
DROP TABLE "_showRepostedByBand";

-- DropTable
DROP TABLE "_showRepostedByUser";

-- DropTable
DROP TABLE "_showRepostedByVenue";
