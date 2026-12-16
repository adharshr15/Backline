-- Originally 20260908201018_require_scene_follow_scene_id, which sorted before
-- 20260909004651_add_scene_genre_craft (the migration that creates sceneId), so
-- fresh databases failed. Renamed to run after it; every statement tolerates
-- already being applied, for databases that ran it under the old name.
--
-- Migration B of the Explore/Scenes rollout. This one TIGHTENS, so it is only
-- safe on a database where scripts/backfill-explore.ts has already run:
--
--   * SET NOT NULL fails if any SceneFollow row still has a null sceneId.
--   * The new unique index fails if two legacy rows with different city casings
--     (e.g. "Houston"/"TX" and "houston"/"tx") collapsed onto the same
--     (followerId, followerType, sceneId). The backfill's dedupe step handles this.
--
-- Verify both before deploying:
--   SELECT count(*) FROM "SceneFollow" WHERE "sceneId" IS NULL;                  -- must be 0
--   SELECT "followerId","followerType","sceneId", count(*) FROM "SceneFollow"
--     GROUP BY 1,2,3 HAVING count(*) > 1;                                        -- must be empty

-- DropIndex
DROP INDEX IF EXISTS "SceneFollow_followerId_followerType_city_state_key";

-- AlterTable
-- city/state are dropped by a later migration, so on a re-run they may be gone.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'SceneFollow' AND column_name = 'city') THEN
    ALTER TABLE "SceneFollow" ALTER COLUMN "city" DROP NOT NULL,
    ALTER COLUMN "state" DROP NOT NULL;
  END IF;
END $$;

ALTER TABLE "SceneFollow" ALTER COLUMN "sceneId" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SceneFollow_followerId_followerType_sceneId_key" ON "SceneFollow"("followerId", "followerType", "sceneId");
