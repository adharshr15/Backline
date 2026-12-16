import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import {
  resetDatabase,
  registerUser,
  auth,
  createBand,
  createScene,
  createPost,
  seedGenres,
  attachGenres,
  TestUser,
} from "./helpers";

/**
 * The Home feed leg for sub-scene follows: following "Austin Hardcore" surfaces
 * hardcore content from Austin, not all of Austin.
 *
 * Its own resetDatabase, so home-feed.test.ts's exact key assertions are never
 * perturbed by these fixtures.
 */

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const daysFromNow = (d: number) => new Date(Date.now() + d * 86_400_000);

describe("sub-scene follows in the Home feed", () => {
  let alice: TestUser;   // the viewer
  let carol: TestUser;   // nobody follows her

  let austinId: string;
  let dallasId: string;

  let hardcoreBand: string;
  let gazeBand: string;
  let dallasHardcoreBand: string;

  let hardcorePost: string;
  let gazePost: string;
  let dallasHardcorePost: string;
  let userPost: string;

  let hardcoreShow: string;
  let gazeShow: string;

  const makeShow = async (sceneId: string, lineup: string[], daysAhead: number) => {
    const show = await prisma.show.create({
      data: {
        date: daysFromNow(daysAhead),
        doors: daysFromNow(daysAhead),
        city: "Austin", state: "TX", country: "USA",
        createdAt: minutesAgo(30 + daysAhead),
        sceneId,
      },
    });
    for (const bandId of lineup) {
      await prisma.showBand.create({ data: { showId: show.id, bandId } });
    }
    return show.id;
  };

  const feed = () =>
    request(app)
      .get(`/feed?profileType=user&profileId=${alice.id}&limit=30`)
      .set(auth(alice.token));

  const postIds = (body: any): string[] =>
    body.items.filter((i: any) => i.kind === "POST").map((i: any) => i.post.id);
  const showIds = (body: any): string[] =>
    body.items.filter((i: any) => i.kind === "SHOW").map((i: any) => i.show.id);
  const postItem = (body: any, id: string) =>
    body.items.find((i: any) => i.kind === "POST" && i.post.id === id);
  const showItem = (body: any, id: string) =>
    body.items.find((i: any) => i.kind === "SHOW" && i.show.id === id);

  const followFacet = (genre: string) =>
    request(app).post("/scenes/follow").set(auth(alice.token))
      .send({ sceneId: austinId, genre, followerId: alice.id, followerType: "user" });

  const clearFollows = async () => {
    await prisma.subSceneFollow.deleteMany({});
    await prisma.sceneFollow.deleteMany({});
  };

  beforeAll(async () => {
    await resetDatabase();
    await seedGenres();

    alice = await registerUser({ username: "alice_subfeed" });
    carol = await registerUser({ username: "carol_subfeed" });

    austinId = (await prisma.scene.findUniqueOrThrow({ where: { slug: "austin-tx" } })).id;
    dallasId = await createScene({ city: "Dallas", state: "TX", slug: "dallas-tx" });

    // Carol owns the bands: alice's own profiles are always in her own feed.
    hardcoreBand = await createBand(carol, "Austin Rage");
    gazeBand = await createBand(carol, "Austin Gaze");
    dallasHardcoreBand = await createBand(carol, "Dallas Rage");

    await prisma.band.updateMany({
      where: { id: { in: [hardcoreBand, gazeBand] } },
      data: { sceneId: austinId },
    });
    await prisma.band.updateMany({
      where: { id: dallasHardcoreBand },
      data: { sceneId: dallasId, city: "Dallas", state: "TX" },
    });

    await attachGenres(hardcoreBand, ["hardcore"]);
    await attachGenres(gazeBand, ["shoegaze"]);
    await attachGenres(dallasHardcoreBand, ["hardcore"]);

    const post = (ownerType: "USER" | "BAND", ownerId: string, sceneId: string, minutes: number) =>
      createPost({ uploader: carol, ownerType, ownerId, sceneId, createdAt: minutesAgo(minutes) });

    hardcorePost = await post("BAND", hardcoreBand, austinId, 10);
    gazePost = await post("BAND", gazeBand, austinId, 11);
    dallasHardcorePost = await post("BAND", dallasHardcoreBand, dallasId, 12);
    userPost = await post("USER", carol.id, austinId, 13);

    hardcoreShow = await makeShow(austinId, [hardcoreBand], 5);
    gazeShow = await makeShow(austinId, [gazeBand], 6);
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("posts", () => {
    it("includes posts from bands carrying the followed genre in that scene", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      expect(res.status).toBe(200);
      expect(postIds(res.body)).toContain(hardcorePost);
    });

    it("excludes the same scene's other genres", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      expect(postIds(res.body)).not.toContain(gazePost);
    });

    it("excludes the same genre in another scene", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      expect(postIds(res.body)).not.toContain(dallasHardcorePost);
    });

    it("excludes a user-owned post in the scene", async () => {
      // Documented limitation, pinned so it stays a decision: posts carry no
      // genre, so a sub-scene post is one whose owning *band* carries it. Users
      // and venues have no genres, so their posts arrive only via a show.
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      expect(postIds(res.body)).not.toContain(userPost);
    });

    it("labels the post with the sub-scene it arrived through", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      const item = postItem(res.body, hardcorePost);

      expect(item.reason.type).toBe("SUB_SCENE");
      expect(item.reason.scene.id).toBe(austinId);
      expect(item.reason.genre.slug).toBe("hardcore");
    });
  });

  describe("shows", () => {
    it("includes a show whose lineup carries the followed genre", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      expect(showIds(res.body)).toContain(hardcoreShow);
    });

    it("excludes a show whose lineup does not", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      expect(showIds(res.body)).not.toContain(gazeShow);
    });

    it("labels the show with the sub-scene", async () => {
      await clearFollows();
      await followFacet("hardcore");

      const res = await feed();
      const item = showItem(res.body, hardcoreShow);

      expect(item.reason.type).toBe("SUB_SCENE");
      expect(item.reason.genre.slug).toBe("hardcore");
    });
  });

  describe("with the parent scene also followed", () => {
    it("surfaces the whole scene once, credited to the scene", async () => {
      // The whole-scene follow supersedes the facet, so the narrower leg is
      // dropped rather than queried twice.
      await clearFollows();
      await followFacet("hardcore");
      await request(app).post("/scenes/follow").set(auth(alice.token))
        .send({ sceneId: austinId, followerId: alice.id, followerType: "user" });

      const res = await feed();
      const ids = postIds(res.body);

      expect(ids.filter(id => id === hardcorePost)).toHaveLength(1);
      // Following all of Austin means the shoegaze post is in scope again.
      expect(ids).toContain(gazePost);
      expect(postItem(res.body, hardcorePost).reason.type).toBe("SCENE");
    });
  });

  describe("with nothing followed", () => {
    it("surfaces none of the scene's posts", async () => {
      await clearFollows();

      const res = await feed();
      const ids = postIds(res.body);

      expect(ids).not.toContain(hardcorePost);
      expect(ids).not.toContain(gazePost);
    });
  });
});
