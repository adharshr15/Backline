import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../src/lib/prisma";

/**
 * `prisma migrate deploy` applies migrations in directory-name order. A migration
 * that sorts before the one creating what it touches breaks every fresh database
 * (new clones, CI, a new research DB) while existing ones look fine. This replays
 * the whole history, in that order, into a scratch schema inside one transaction
 * that is always rolled back, so it leaves nothing behind.
 */

const MIGRATIONS = path.join(__dirname, "..", "prisma", "migrations");
const ROLLBACK = "replay-ok-rollback";

const migrationNames = () =>
  fs.readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(MIGRATIONS, d.name, "migration.sql")))
    .map(d => d.name)
    .sort();

afterAll(async () => {
  await prisma.$disconnect();
});

describe("migration history", () => {
  it("applies cleanly to an empty database in name order", async () => {
    const schema = `migration_replay_${process.pid}`;
    let failed: { name: string; error: string } | null = null;
    let sceneIdNullable: string | undefined;

    try {
      await prisma.$transaction(async tx => {
        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        for (const name of migrationNames()) {
          // Point explicit "public". references at the scratch schema, and drop the
          // BEGIN/COMMIT some generated migrations carry: a COMMIT here would end
          // (and keep) the outer transaction this replay relies on rolling back.
          const sql = fs.readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8")
            .replace(/"public"\./g, `"${schema}".`)
            .replace(/^\s*(BEGIN|COMMIT)\s*;\s*$/gim, "");
          try {
            await tx.$executeRawUnsafe(sql);
          } catch (e) {
            failed = { name, error: (e as Error).message.split("\n").slice(-3).join(" ") };
            throw e;
          }
        }
        // Databases that applied the SceneFollow tightening under its old,
        // mis-ordered name re-apply it under the new one on their next deploy, on
        // top of everything after it. That must be a no-op, not an error.
        const tightening = migrationNames().find(n => n.endsWith("_require_scene_follow_scene_id"))!;
        try {
          await tx.$executeRawUnsafe(fs.readFileSync(path.join(MIGRATIONS, tightening, "migration.sql"), "utf8"));
        } catch (e) {
          failed = { name: `${tightening} (re-run)`, error: (e as Error).message.split("\n").slice(-3).join(" ") };
          throw e;
        }
        const rows = await tx.$queryRawUnsafe<{ is_nullable: string }[]>(
          `SELECT is_nullable FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = 'SceneFollow' AND column_name = 'sceneId'`,
          schema,
        );
        sceneIdNullable = rows[0]?.is_nullable;
        throw new Error(ROLLBACK);
      }, { timeout: 120_000, maxWait: 10_000 });
    } catch (e) {
      if ((e as Error).message !== ROLLBACK && !failed) throw e;
    }

    expect(failed).toBeNull();
    // The end state matches schema.prisma: SceneFollow.sceneId is required.
    expect(sceneIdNullable).toBe("NO");
  });

  it("orders the SceneFollow tightening after the migration that adds sceneId", () => {
    const names = migrationNames();
    const tightening = names.find(n => n.endsWith("_require_scene_follow_scene_id"));
    const adds = names.find(n => n.endsWith("_add_scene_genre_craft"));
    expect(tightening && adds && tightening > adds).toBe(true);
  });
});
