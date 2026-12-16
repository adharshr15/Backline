import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import {
  resetDatabase,
  registerUser,
  auth,
  createBand,
  seedGenres,
  attachGenres,
  TestUser,
} from "./helpers";

/**
 * Following a sub-scene ("Houston Hardcore") independently of its parent scene
 * and of the scene's other facets.
 *
 * The bug this fixes: SceneFollow is keyed (follower, scene) with no genre, so
 * following the facet and following the city wrote the same row.
 */
describe("sub-scene follows", () => {
  let alice: TestUser;
  let mallory: TestUser;
  let houstonId: string;
  let aliceBandId: string;
  let hardcoreId: string;
  let shoegazeId: string;

  const clearFollows = async () => {
    await prisma.subSceneFollow.deleteMany({});
    await prisma.sceneFollow.deleteMany({});
  };

  const follow = (user: TestUser, body: Record<string, unknown>) =>
    request(app).post("/scenes/follow").set(auth(user.token)).send(body);

  const unfollow = (user: TestUser, body: Record<string, unknown>) =>
    request(app).delete("/scenes/follow").set(auth(user.token)).send(body);

  beforeAll(async () => {
    await resetDatabase();
    await seedGenres();

    alice = await registerUser({ username: "alice_subscene", city: "Houston", state: "TX" });
    mallory = await registerUser({ username: "mallory_subscene", city: "Houston", state: "TX" });

    houstonId = (await prisma.scene.findUniqueOrThrow({ where: { slug: "houston-tx" } })).id;

    hardcoreId = (await prisma.genre.findUniqueOrThrow({ where: { slug: "hardcore" } })).id;
    shoegazeId = (await prisma.genre.findUniqueOrThrow({ where: { slug: "shoegaze" } })).id;

    // Two Houston bands, so the scene has hardcore and shoegaze facets.
    aliceBandId = await createBand(alice, "Rage Sub Band");
    const gazeBandId = await createBand(alice, "Gaze Sub Band");
    await prisma.band.updateMany({
      where: { id: { in: [aliceBandId, gazeBandId] } },
      data: { sceneId: houstonId, city: "Houston", state: "TX" },
    });
    await attachGenres(aliceBandId, ["hardcore"]);
    await attachGenres(gazeBandId, ["shoegaze"]);

    // A retired facet, to prove the write path refuses inactive genres.
    await prisma.genre.create({
      data: { slug: "retired-zz", name: "Retired", isActive: false },
    });
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("POST /scenes/follow with a genre", () => {
    it("writes a sub-scene follow and no whole-scene follow", async () => {
      // The bug: this used to be the same row as following Houston.
      await clearFollows();

      const res = await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(200);
      expect(res.body.scene.slug).toBe("houston-tx");
      expect(res.body.genre).toMatchObject({ slug: "hardcore" });

      const facets = await prisma.subSceneFollow.findMany({ where: { followerId: alice.id } });
      expect(facets).toHaveLength(1);
      expect(facets[0]).toMatchObject({ sceneId: houstonId, genreId: hardcoreId });

      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
    });

    it("coexists with a whole-scene follow without inflating its follower count", async () => {
      await clearFollows();

      await follow(alice, { sceneId: houstonId, followerId: alice.id, followerType: "user" });
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(1);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(1);

      const res = await request(app).get("/scenes/houston-tx");
      expect(res.body.counts.followers).toBe(1);
    });

    it("follows two facets of one scene independently", async () => {
      await clearFollows();

      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });
      await follow(alice, {
        sceneId: houstonId, genre: "shoegaze", followerId: alice.id, followerType: "user",
      });

      const rows = await prisma.subSceneFollow.findMany({ where: { followerId: alice.id } });
      expect(rows.map(r => r.genreId).sort()).toEqual([hardcoreId, shoegazeId].sort());
    });

    it("is idempotent", async () => {
      await clearFollows();

      const body = {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      };
      await follow(alice, body);
      const second = await follow(alice, body);

      expect(second.status).toBe(200);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(1);
    });

    it("accepts the facet by slug as well as by sceneId", async () => {
      await clearFollows();

      const res = await follow(alice, {
        slug: "houston-tx", genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(200);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(1);
    });

    it("404s an unknown genre and writes nothing", async () => {
      await clearFollows();

      const res = await follow(alice, {
        sceneId: houstonId, genre: "not-a-genre", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(404);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
    });

    it("404s an inactive genre", async () => {
      await clearFollows();

      const res = await follow(alice, {
        sceneId: houstonId, genre: "retired-zz", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(404);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
    });

    it("400s a genre that is not a string", async () => {
      // A malformed facet must not fall through to following the whole scene.
      await clearFollows();

      for (const genre of [5, ["hardcore"], { slug: "hardcore" }]) {
        const res = await follow(alice, {
          sceneId: houstonId, genre, followerId: alice.id, followerType: "user",
        });
        expect(res.status).toBe(400);
      }

      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
    });

    it("404s an unknown scene with a valid genre, and creates no scene", async () => {
      const res = await follow(alice, {
        slug: "nowhere-zz", genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(404);
      expect(await prisma.scene.findUnique({ where: { slug: "nowhere-zz" } })).toBeNull();
    });

    it("refuses to follow a facet as another profile, and writes nothing", async () => {
      await clearFollows();

      const res = await follow(mallory, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(403);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
    });

    it("refuses to follow a facet as a band the caller is not in", async () => {
      await clearFollows();

      const res = await follow(mallory, {
        sceneId: houstonId, genre: "hardcore", followerId: aliceBandId, followerType: "band",
      });

      expect(res.status).toBe(403);
      expect(await prisma.subSceneFollow.count({ where: { followerId: aliceBandId } })).toBe(0);
    });

    it("does not create a scene as a side effect of a refused facet follow", async () => {
      const res = await follow(mallory, {
        city: "Amarillo", state: "TX", genre: "hardcore",
        followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(403);
      expect(await prisma.scene.findUnique({ where: { slug: "amarillo-tx" } })).toBeNull();
    });

    it("401s without a token", async () => {
      const res = await request(app).post("/scenes/follow").send({
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });
      expect(res.status).toBe(401);
    });
  });

  describe("DELETE /scenes/follow with a genre", () => {
    it("removes only the named facet", async () => {
      await clearFollows();
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });
      await follow(alice, {
        sceneId: houstonId, genre: "shoegaze", followerId: alice.id, followerType: "user",
      });

      const res = await unfollow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(200);
      const rows = await prisma.subSceneFollow.findMany({ where: { followerId: alice.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].genreId).toBe(shoegazeId);
    });

    it("leaves the whole-scene follow intact", async () => {
      await clearFollows();
      await follow(alice, { sceneId: houstonId, followerId: alice.id, followerType: "user" });
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      await unfollow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(1);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
    });

    it("unfollowing the whole scene leaves facet follows intact", async () => {
      // Independence runs both directions: leaving Houston must not silently
      // drop Houston Hardcore.
      await clearFollows();
      await follow(alice, { sceneId: houstonId, followerId: alice.id, followerType: "user" });
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      await unfollow(alice, { sceneId: houstonId, followerId: alice.id, followerType: "user" });

      expect(await prisma.sceneFollow.count({ where: { followerId: alice.id } })).toBe(0);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(1);
    });

    it("refuses to unfollow a facet as another profile, and the row survives", async () => {
      await clearFollows();
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      const res = await unfollow(mallory, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect(res.status).toBe(403);
      expect(await prisma.subSceneFollow.count({ where: { followerId: alice.id } })).toBe(1);
    });

    it("404s an unknown genre", async () => {
      const res = await unfollow(alice, {
        sceneId: houstonId, genre: "not-a-genre", followerId: alice.id, followerType: "user",
      });
      expect(res.status).toBe(404);
    });
  });

  describe("GET /scenes/:slug/following?genre=", () => {
    it("reports facet follow state separately from the scene's", async () => {
      await clearFollows();

      const state = (qs: string) =>
        request(app).get(
          `/scenes/houston-tx/following?followerId=${alice.id}&followerType=user${qs}`,
        );

      expect((await state("&genre=hardcore")).body).toEqual({ isFollowing: false });

      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      expect((await state("&genre=hardcore")).body).toEqual({ isFollowing: true });
      // Neither the other facet nor the parent scene is implied by it.
      expect((await state("&genre=shoegaze")).body).toEqual({ isFollowing: false });
      expect((await state("")).body).toEqual({ isFollowing: false });
    });

    it("404s an unknown genre", async () => {
      const res = await request(app).get(
        `/scenes/houston-tx/following?followerId=${alice.id}&followerType=user&genre=not-a-genre`,
      );
      expect(res.status).toBe(404);
    });
  });

  describe("GET /scenes/following/sub-scenes", () => {
    it("lists followed facets with their scene and genre", async () => {
      await clearFollows();
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      const res = await request(app).get(
        `/scenes/following/sub-scenes?followerId=${alice.id}&followerType=user`,
      );

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].scene).toMatchObject({ slug: "houston-tx", city: "Houston" });
      expect(res.body[0].genre).toMatchObject({ slug: "hardcore" });
    });

    it("is not mixed into GET /scenes/following", async () => {
      // That endpoint feeds the location pickers, which key on city -- facets
      // there would show up as duplicate cities.
      await clearFollows();
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      const res = await request(app).get(
        `/scenes/following?followerId=${alice.id}&followerType=user`,
      );

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(0);
    });

    it("400s without follower identification", async () => {
      expect((await request(app).get("/scenes/following/sub-scenes")).status).toBe(400);
    });

    it("clamps an oversized limit", async () => {
      const res = await request(app).get(
        `/scenes/following/sub-scenes?followerId=${alice.id}&followerType=user&limit=99999`,
      );
      expect(res.status).toBe(200);
      expect(res.body.length).toBeLessThanOrEqual(200);
    });
  });

  describe("facet follower counts on the scene payload", () => {
    it("appear per chip, and only on the chip followed", async () => {
      await clearFollows();
      await follow(alice, {
        sceneId: houstonId, genre: "hardcore", followerId: alice.id, followerType: "user",
      });

      const res = await request(app).get("/scenes/houston-tx");
      const byslug = (s: string) => res.body.topGenres.find((g: any) => g.slug === s);

      expect(byslug("hardcore").followers).toBe(1);
      expect(byslug("shoegaze").followers).toBe(0);
      // And the city's own count is untouched by it.
      expect(res.body.counts.followers).toBe(0);
    });
  });
});
