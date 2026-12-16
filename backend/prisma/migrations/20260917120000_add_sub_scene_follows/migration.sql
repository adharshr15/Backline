-- Following "Austin Hardcore" independently of "Austin" and of "Austin Shoegaze".
--
-- A new table rather than a nullable SceneFollow.genreId: NULLs are distinct in a
-- Postgres unique index, so whole-scene follows would stop being deduped, and
-- Scene follower counts must keep excluding facet followers.
--
-- Purely additive: no backfill, and every existing SceneFollow row keeps its
-- current meaning (a follow of the whole scene).

-- CreateTable
CREATE TABLE "SubSceneFollow" (
    "id" TEXT NOT NULL,
    "followerId" TEXT NOT NULL,
    "followerType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sceneId" TEXT NOT NULL,
    "genreId" TEXT NOT NULL,

    CONSTRAINT "SubSceneFollow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SubSceneFollow_followerId_followerType_idx" ON "SubSceneFollow"("followerId", "followerType");

-- CreateIndex
CREATE INDEX "SubSceneFollow_sceneId_genreId_idx" ON "SubSceneFollow"("sceneId", "genreId");

-- CreateIndex
CREATE UNIQUE INDEX "SubSceneFollow_followerId_followerType_sceneId_genreId_key" ON "SubSceneFollow"("followerId", "followerType", "sceneId", "genreId");

-- AddForeignKey
ALTER TABLE "SubSceneFollow" ADD CONSTRAINT "SubSceneFollow_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubSceneFollow" ADD CONSTRAINT "SubSceneFollow_genreId_fkey" FOREIGN KEY ("genreId") REFERENCES "Genre"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
