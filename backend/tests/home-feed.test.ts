import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import {
  resetDatabase,
  registerUser,
  auth,
  createBand,
  createVenue,
  createScene,
  createPost,
  TestUser,
} from "./helpers";

/**
 * GET /feed -- the Home feed. Posts and upcoming shows from what a profile
 * follows, plus media posted to those shows, newest activity first.
 *
 * Like /shows/feed it discloses the profile's follow graph, so the caller must
 * be able to act as the profile.
 */

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const daysFromNow = (d: number) => new Date(Date.now() + d * 86_400_000);

const makeShow = async (data: {
  daysAhead: number;
  createdAt?: Date;
  createdByBandId?: string;
  venueId?: string;
  sceneId?: string;
  deletedAt?: Date;
  lineup?: string[];
}) => {
  const { daysAhead, lineup = [], ...rest } = data;
  const show = await prisma.show.create({
    data: {
      date: daysFromNow(daysAhead),
      doors: daysFromNow(daysAhead),
      city: "Austin", state: "TX", country: "USA",
      ...rest,
    },
  });
  for (const bandId of lineup) await prisma.showBand.create({ data: { showId: show.id, bandId } });
  return show.id;
};

describe("GET /feed", () => {
  let alice: TestUser;   // the viewer
  let bob: TestUser;     // followed; manages the followed band and venue
  let carol: TestUser;   // nobody follows her
  let dave: TestUser;    // followed, then soft-deleted
  let mallory: TestUser;

  let aliceBand: string;
  let followedBand: string;
  let otherBand: string;
  let followedVenue: string;
  let dallasScene: string;

  let creatorShow: string;
  let lineupShow: string;
  let venueShow: string;
  let sceneShow: string;
  let repostedShow: string;
  let unrelatedShow: string;
  let pastShow: string;
  let deletedShow: string;

  let ownPost: string;
  let userPost: string;
  let bandPost: string;
  let venuePost: string;
  let scenePost: string;
  let unrelatedPost: string;
  let deletedPost: string;
  let deadOwnerPost: string;
  let pastMediaPost: string;
  let repostMediaPost: string;
  let sceneMediaPost: string;
  let unrelatedMediaPost: string;
  let deletedShowMediaPost: string;
  let followedDeletedShowPost: string;
  let dualPost: string;

  const feed = (user: TestUser, qs: string) =>
    request(app).get(`/feed?${qs}`).set(auth(user.token));
  const aliceQs = () => `profileType=user&profileId=${alice.id}`;
  const aliceFeed = (extra = "") => feed(alice, `${aliceQs()}&limit=30${extra}`);
  const keys = (body: any): string[] => body.items.map((i: any) => i.key);
  const item = (body: any, key: string) => body.items.find((i: any) => i.key === key);

  beforeAll(async () => {
    await resetDatabase();

    alice = await registerUser({ username: "alice_home" });
    bob = await registerUser({ username: "bob_home" });
    carol = await registerUser({ username: "carol_home" });
    dave = await registerUser({ username: "dave_home" });
    mallory = await registerUser({ username: "mallory_home" });

    aliceBand = await createBand(alice, "Alice Home Band");
    followedBand = await createBand(bob, "Followed Home Band");
    otherBand = await createBand(carol, "Other Home Band");
    followedVenue = await createVenue(bob, "Followed Home Venue");
    dallasScene = await createScene({ city: "Dallas", state: "TX", slug: "dallas-tx" });

    const follow = (followeeType: string, followeeId: string) =>
      request(app).post("/follows").set(auth(alice.token))
        .send({ followerType: "USER", followeeType, followeeId });
    await follow("USER", bob.id);
    await follow("USER", dave.id);
    await follow("BAND", followedBand);
    await follow("VENUE", followedVenue);
    await request(app).post("/scenes/follow").set(auth(alice.token)).send({
      sceneId: dallasScene, followerId: alice.id, followerType: "user",
    });

    creatorShow = await makeShow({ daysAhead: 5, createdAt: minutesAgo(50), createdByBandId: followedBand });
    lineupShow = await makeShow({ daysAhead: 6, createdAt: minutesAgo(51), createdByBandId: otherBand, lineup: [followedBand] });
    venueShow = await makeShow({ daysAhead: 7, createdAt: minutesAgo(52), venueId: followedVenue });
    sceneShow = await makeShow({ daysAhead: 8, createdAt: minutesAgo(53), sceneId: dallasScene });
    repostedShow = await makeShow({ daysAhead: 9, createdAt: daysFromNow(-30), createdByBandId: otherBand });
    unrelatedShow = await makeShow({ daysAhead: 10, createdAt: minutesAgo(54), createdByBandId: otherBand });
    pastShow = await makeShow({ daysAhead: -10, createdAt: daysFromNow(-12), createdByBandId: followedBand, lineup: [followedBand] });
    deletedShow = await makeShow({ daysAhead: 11, createdAt: minutesAgo(55), lineup: [followedBand], deletedAt: new Date() });

    const post = (
      uploader: TestUser,
      ownerType: "USER" | "BAND" | "VENUE",
      ownerId: string,
      minutes: number,
      extra: { sceneId?: string; showId?: string; deletedAt?: Date } = {},
    ) => createPost({ uploader, ownerType, ownerId, createdAt: minutesAgo(minutes), ...extra });

    ownPost = await post(alice, "USER", alice.id, 1);
    userPost = await post(bob, "USER", bob.id, 10);
    bandPost = await post(bob, "BAND", followedBand, 11);
    venuePost = await post(bob, "VENUE", followedVenue, 12);
    scenePost = await post(carol, "USER", carol.id, 13, { sceneId: dallasScene });
    unrelatedPost = await post(carol, "USER", carol.id, 14);
    deletedPost = await post(bob, "USER", bob.id, 15, { deletedAt: new Date() });
    deadOwnerPost = await post(dave, "USER", dave.id, 16);
    pastMediaPost = await post(carol, "USER", carol.id, 20, { showId: pastShow });
    repostMediaPost = await post(carol, "USER", carol.id, 21, { showId: repostedShow });
    sceneMediaPost = await post(carol, "USER", carol.id, 22, { showId: sceneShow });
    unrelatedMediaPost = await post(carol, "USER", carol.id, 23, { showId: unrelatedShow });
    deletedShowMediaPost = await post(carol, "USER", carol.id, 24, { showId: deletedShow });
    followedDeletedShowPost = await post(bob, "USER", bob.id, 25, { showId: deletedShow });
    dualPost = await post(bob, "USER", bob.id, 26, { showId: pastShow });

    await prisma.user.update({ where: { id: dave.id }, data: { deletedAt: new Date() } });

    // Reposted last, so both reposts are newer than every post above.
    await request(app).post(`/shows/${repostedShow}/repost`).set(auth(bob.token))
      .send({ reposterType: "user" });
    await request(app).post(`/shows/${repostedShow}/repost`).set(auth(bob.token))
      .send({ reposterType: "band", reposterBandId: followedBand });
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("authorization", () => {
    it("401s without a token", async () => {
      const res = await request(app).get(`/feed?${aliceQs()}`);
      expect(res.status).toBe(401);
    });

    it("refuses to read another user's feed", async () => {
      const res = await feed(mallory, aliceQs());
      expect(res.status).toBe(403);
    });

    it("refuses to read a band's feed when not a member", async () => {
      const res = await feed(mallory, `profileType=band&profileId=${aliceBand}`);
      expect(res.status).toBe(403);
    });

    it("allows a band member to read the band's feed", async () => {
      const res = await feed(alice, `profileType=band&profileId=${aliceBand}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.items)).toBe(true);
    });

    it("400s on a missing or invalid profileType", async () => {
      expect((await feed(alice, `profileId=${alice.id}`)).status).toBe(400);
      expect((await feed(alice, `profileType=wizard&profileId=${alice.id}`)).status).toBe(400);
    });

    it("400s on a malformed cursor", async () => {
      const res = await feed(alice, `${aliceQs()}&cursor=not-a-cursor`);
      expect(res.status).toBe(400);
    });
  });

  describe("posts", () => {
    it("includes posts from followed users, bands, venues and scenes, and the profile's own", async () => {
      const res = await aliceFeed();
      expect(res.status).toBe(200);
      expect(keys(res.body)).toEqual(expect.arrayContaining(
        [ownPost, userPost, bandPost, venuePost, scenePost].map(id => `POST:${id}`),
      ));
      expect(item(res.body, `POST:${userPost}`).reason.type).toBe("FOLLOWED");
      expect(item(res.body, `POST:${scenePost}`).reason.type).toBe("SCENE");
    });

    it("excludes unrelated, deleted, and deleted-owner posts", async () => {
      const k = keys((await aliceFeed()).body);
      for (const id of [unrelatedPost, deletedPost, deadOwnerPost]) {
        expect(k).not.toContain(`POST:${id}`);
      }
    });

    it("returns posts in the post API shape", async () => {
      const post = item((await aliceFeed()).body, `POST:${bandPost}`).post;
      expect(post.ownerBand).toMatchObject({ id: followedBand, name: "Followed Home Band" });
      expect(post._count).toEqual({ comments: 0, likes: 0 });
      expect(post.likedByViewer).toBe(false);
    });
  });

  describe("shows", () => {
    it("includes upcoming shows by creator, lineup, venue and scene", async () => {
      const res = await aliceFeed();

      expect(item(res.body, `SHOW:${creatorShow}`).reason)
        .toMatchObject({ type: "FOLLOWED", by: { id: followedBand } });
      expect(item(res.body, `SHOW:${lineupShow}`).reason)
        .toMatchObject({ type: "FOLLOWED", by: { id: followedBand } });
      expect(item(res.body, `SHOW:${venueShow}`).reason)
        .toMatchObject({ type: "FOLLOWED", by: { id: followedVenue } });
      expect(item(res.body, `SHOW:${sceneShow}`).reason)
        .toMatchObject({ type: "SCENE", scene: { id: dallasScene } });
    });

    it("excludes past, deleted and unrelated shows", async () => {
      const k = keys((await aliceFeed()).body);
      for (const id of [pastShow, deletedShow, unrelatedShow]) {
        expect(k).not.toContain(`SHOW:${id}`);
      }
    });

    it("returns shows in the existing show API shape, with the creator summarized", async () => {
      const entry = item((await aliceFeed()).body, `SHOW:${creatorShow}`);
      expect(entry.creator).toMatchObject({ id: followedBand, name: "Followed Home Band" });
      expect(entry.show.repostedByUsers).toEqual([]);
      expect(entry.show.reposts).toBeUndefined();
    });
  });

  describe("show media", () => {
    it("includes media posted to a past show a followed band played, linked to the show", async () => {
      const media = item((await aliceFeed()).body, `POST:${pastMediaPost}`);
      expect(media.reason.type).toBe("SHOW_MEDIA");
      expect(media.post.show.id).toBe(pastShow);
    });

    it("includes media posted to a show a followee reposted or a followed scene hosts", async () => {
      const res = await aliceFeed();
      expect(item(res.body, `POST:${repostMediaPost}`).reason.type).toBe("SHOW_MEDIA");
      expect(item(res.body, `POST:${sceneMediaPost}`).reason.type).toBe("SHOW_MEDIA");
    });

    it("excludes media posted to unrelated or deleted shows", async () => {
      const k = keys((await aliceFeed()).body);
      expect(k).not.toContain(`POST:${unrelatedMediaPost}`);
      expect(k).not.toContain(`POST:${deletedShowMediaPost}`);
    });

    it("keeps a followed owner's post on a deleted show, without the show link", async () => {
      const entry = item((await aliceFeed()).body, `POST:${followedDeletedShowPost}`);
      expect(entry.reason.type).toBe("FOLLOWED");
      expect(entry.post.show).toBeNull();
    });

    it("lists a post that qualifies two ways once, as followed", async () => {
      const res = await aliceFeed();
      const entries = res.body.items.filter((i: any) => i.key === `POST:${dualPost}`);
      expect(entries).toHaveLength(1);
      expect(entries[0].reason.type).toBe("FOLLOWED");
    });
  });

  describe("reposts", () => {
    it("surfaces an old show at the time it was reposted", async () => {
      const k = keys((await aliceFeed()).body);
      expect(k).toContain(`SHOW:${repostedShow}`);
      expect(k.indexOf(`SHOW:${repostedShow}`)).toBeLessThan(k.indexOf(`POST:${ownPost}`));
    });

    it("lists a show reposted by two followees once, crediting both", async () => {
      const res = await aliceFeed();
      const entries = res.body.items.filter((i: any) => i.key === `SHOW:${repostedShow}`);
      expect(entries).toHaveLength(1);
      expect(entries[0].reason.type).toBe("REPOST");
      expect([bob.id, followedBand]).toContain(entries[0].reason.by.id);
      expect(entries[0].reason.othersCount).toBe(1);
    });
  });

  describe("disclosure", () => {
    it("never returns email addresses or password hashes", async () => {
      const text = JSON.stringify((await aliceFeed()).body);
      expect(text).not.toContain('"password"');
      expect(text).not.toContain('"email"');
    });
  });

  describe("ordering and paging", () => {
    it("orders by activity, newest first", async () => {
      const times = (await aliceFeed()).body.items.map((i: any) => Date.parse(i.at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it("clamps an oversized limit", async () => {
      const res = await feed(alice, `${aliceQs()}&limit=99999`);
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(30);
    });

    it("pages through the cursor without duplicates or gaps", async () => {
      const all = keys((await aliceFeed()).body);
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await feed(alice, `${aliceQs()}&limit=4${cursor ? `&cursor=${cursor}` : ""}`);
        expect(res.status).toBe(200);
        paged.push(...keys(res.body));
        cursor = res.body.nextCursor;
      } while (cursor);

      expect(paged).toEqual(all);
    });

    // Last: it adds a post the other tests would then see.
    it("does not shift pages when a post is created mid-scroll", async () => {
      const first = await feed(alice, `${aliceQs()}&limit=4`);
      const late = await createPost({
        uploader: bob, ownerType: "USER", ownerId: bob.id,
        createdAt: new Date(Date.now() + 5_000),
      });
      const second = await feed(alice, `${aliceQs()}&limit=4&cursor=${first.body.nextCursor}`);

      const firstKeys = keys(first.body);
      const secondKeys = keys(second.body);
      expect(secondKeys).not.toContain(`POST:${late}`);
      expect(secondKeys.filter(k => firstKeys.includes(k))).toEqual([]);
    });
  });
});
