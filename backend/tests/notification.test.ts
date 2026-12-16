import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import {
  resetDatabase,
  registerUser,
  auth,
  createBand,
  createVenue,
  createPost,
  futureDate,
  setCrafts,
  TestUser,
} from "./helpers";

/**
 * In-app notifications: written when a like, comment, repost, RSVP, follow or
 * craft recommendation happens, retracted when it is undone, read through
 * GET /notifications.
 */
describe("notifications", () => {
  let alice: TestUser; // owns the post, aliceBand and aliceVenue; aliceBand created the show
  let bob: TestUser;   // the one engaging
  let carol: TestUser; // carolBand is on the show's lineup
  let aliceBand: string;
  let aliceVenue: string;
  let bobBand: string;
  let carolBand: string;
  let postId: string;
  let showId: string;

  const list = (user: TestUser, profileType: string, profileId: string, query: object = {}) =>
    request(app).get("/notifications").set(auth(user.token)).query({ profileType, profileId, ...query });
  const unreadCount = (user: TestUser, profileType: string, profileId: string) =>
    request(app).get("/notifications/unread-count").set(auth(user.token)).query({ profileType, profileId });
  const rowsFor = (recipientType: string, recipientId: string) =>
    prisma.notification.findMany({ where: { recipientType, recipientId } });
  const like = (user: TestUser, likerType: string, likerId: string, id = postId) =>
    request(app).post(`/posts/${id}/like`).set(auth(user.token)).send({ likerType, likerId });
  const recipientsOf = (type: "SHOW_REPOST" | "SHOW_RSVP") =>
    prisma.notification.findMany({ where: { showId, type } })
      .then(rows => rows.map(r => `${r.recipientType}:${r.recipientId}`).sort());

  beforeAll(async () => {
    await resetDatabase();
    alice = await registerUser({ username: "alice_notif", name: "Alice" });
    bob = await registerUser({ username: "bob_notif", name: "Bob" });
    carol = await registerUser({ username: "carol_notif", name: "Carol" });
    aliceBand = await createBand(alice, "Alice Notif Band");
    aliceVenue = await createVenue(alice, "Alice Notif Venue");
    bobBand = await createBand(bob, "Bob Notif Band");
    carolBand = await createBand(carol, "Carol Notif Band");
    postId = await createPost({ uploader: alice, ownerType: "USER", ownerId: alice.id });

    // aliceBand both created the show and plays it: it must be notified once.
    const show = await prisma.show.create({
      data: {
        date: new Date(futureDate(5)), doors: new Date(futureDate(5)),
        city: "Austin", state: "TX", country: "USA",
        createdByBandId: aliceBand,
        venueId: aliceVenue,
        bands: { create: [{ bandId: aliceBand }, { bandId: carolBand }] },
      },
    });
    showId = show.id;
  });

  beforeEach(async () => {
    await prisma.notification.deleteMany();
    await prisma.postLike.deleteMany();
    await prisma.showRepost.deleteMany();
    await prisma.follow.deleteMany();
    await prisma.craftRecommendation.deleteMany();
    await prisma.show.update({
      where: { id: showId },
      data: { rsvpUsers: { set: [] }, rsvpBands: { set: [] }, rsvpVenues: { set: [] } },
    });
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("post likes", () => {
    it("notifies the post owner, with the liker as actor", async () => {
      expect((await like(bob, "USER", bob.id)).status).toBe(201);

      const res = await list(alice, "USER", alice.id);
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(1);

      const [n] = res.body.items;
      expect(n.type).toBe("POST_LIKE");
      expect(n.actor).toMatchObject({ id: bob.id, name: "Bob" });
      expect(n.actor.password).toBeUndefined();
      expect(n.actor.email).toBeUndefined();
      expect(n.post.id).toBe(postId);
      expect(n.readAt).toBeNull();
    });

    it("does not stack duplicates when liked twice", async () => {
      await like(bob, "USER", bob.id);
      await like(bob, "USER", bob.id);
      expect(await rowsFor("USER", alice.id)).toHaveLength(1);
    });

    it("treats a like as a band as its own notification", async () => {
      await like(bob, "USER", bob.id);
      await like(bob, "BAND", bobBand);
      const rows = await rowsFor("USER", alice.id);
      expect(rows.map(r => r.actorType).sort()).toEqual(["BAND", "USER"]);
    });

    it("does not notify you of your own like", async () => {
      await like(alice, "USER", alice.id);
      expect(await rowsFor("USER", alice.id)).toHaveLength(0);
    });

    it("retracts the notification on unlike", async () => {
      await like(bob, "USER", bob.id);
      const res = await request(app).delete(`/posts/${postId}/like`).set(auth(bob.token))
        .query({ likerType: "USER", likerId: bob.id });

      expect(res.status).toBe(200);
      expect(await rowsFor("USER", alice.id)).toHaveLength(0);
    });

    it("does not retract when the unlike is refused", async () => {
      await like(bob, "BAND", bobBand);
      const res = await request(app).delete(`/posts/${postId}/like`).set(auth(carol.token))
        .query({ likerType: "BAND", likerId: bobBand });

      expect(res.status).toBe(403);
      expect(await rowsFor("USER", alice.id)).toHaveLength(1);
    });
  });

  describe("post comments", () => {
    it("notifies once per comment, and retracts a deleted one", async () => {
      const comment = (text: string) => request(app).post(`/posts/${postId}/comments`).set(auth(bob.token))
        .send({ authorType: "USER", authorId: bob.id, text });

      const first = await comment("great set");
      await comment("again");
      expect(first.status).toBe(201);

      const res = await list(alice, "USER", alice.id);
      expect(res.body.items.map((n: any) => n.comment.text).sort()).toEqual(["again", "great set"]);

      await request(app).delete(`/posts/comments/${first.body.id}`).set(auth(bob.token));
      const rows = await rowsFor("USER", alice.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].commentId).not.toBe(first.body.id);
    });
  });

  describe("shows", () => {
    it("notifies the creator, every lineup band and the venue of a repost, once each", async () => {
      const res = await request(app).post(`/shows/${showId}/repost`).set(auth(bob.token))
        .send({ reposterType: "user" });

      expect(res.status).toBe(200);
      expect(await recipientsOf("SHOW_REPOST")).toEqual(
        [`BAND:${aliceBand}`, `BAND:${carolBand}`, `VENUE:${aliceVenue}`].sort(),
      );
    });

    it("retracts repost notifications on unrepost", async () => {
      await request(app).post(`/shows/${showId}/repost`).set(auth(bob.token)).send({ reposterType: "user" });
      await request(app).delete(`/shows/${showId}/repost`).set(auth(bob.token)).send({ reposterType: "user" });
      expect(await recipientsOf("SHOW_REPOST")).toEqual([]);
    });

    it("notifies of an RSVP, skipping the profile that RSVP'd", async () => {
      const res = await request(app).post(`/shows/${showId}/rsvp`).set(auth(alice.token))
        .send({ rsvpType: "band", rsvpBandId: aliceBand });

      expect(res.status).toBe(200);
      expect(await recipientsOf("SHOW_RSVP")).toEqual([`BAND:${carolBand}`, `VENUE:${aliceVenue}`].sort());
    });

    it("retracts RSVP notifications on un-RSVP", async () => {
      await request(app).post(`/shows/${showId}/rsvp`).set(auth(bob.token)).send({ rsvpType: "user" });
      expect(await recipientsOf("SHOW_RSVP")).toHaveLength(3);

      await request(app).delete(`/shows/${showId}/rsvp`).set(auth(bob.token)).send({ rsvpType: "user" });
      expect(await recipientsOf("SHOW_RSVP")).toEqual([]);
    });
  });

  describe("follows and recommendations", () => {
    const followBody = () => ({ followerType: "USER", followeeType: "BAND", followeeId: aliceBand });

    it("notifies the followed profile, and retracts on unfollow", async () => {
      expect((await request(app).post("/follows").set(auth(bob.token)).send(followBody())).status).toBe(201);

      const rows = await rowsFor("BAND", aliceBand);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ type: "FOLLOW", actorType: "USER", actorId: bob.id });

      const listed = await list(alice, "BAND", aliceBand);
      expect(listed.status).toBe(200);
      expect(listed.body.items[0].actor.id).toBe(bob.id);

      expect((await request(app).delete("/follows").set(auth(bob.token)).send(followBody())).status).toBe(200);
      expect(await rowsFor("BAND", aliceBand)).toHaveLength(0);
    });

    it("notifies a user recommended for a craft, and retracts on removal", async () => {
      await setCrafts(alice, [{ craft: "PHOTOGRAPHER" }]);
      const path = `/users/${alice.id}/crafts/PHOTOGRAPHER/recommend`;

      const res = await request(app).post(path).set(auth(bob.token))
        .send({ recommenderType: "USER", recommenderId: bob.id });
      expect(res.status).toBe(201);

      const listed = await list(alice, "USER", alice.id);
      expect(listed.body.items[0]).toMatchObject({ type: "CRAFT_RECOMMENDATION", craft: "PHOTOGRAPHER" });

      await request(app).delete(path).set(auth(bob.token))
        .query({ recommenderType: "USER", recommenderId: bob.id });
      expect(await rowsFor("USER", alice.id)).toHaveLength(0);
    });
  });

  describe("reading", () => {
    it("pages newest first without overlap", async () => {
      await like(bob, "USER", bob.id);
      await like(bob, "BAND", bobBand);
      await like(carol, "USER", carol.id);

      const first = await list(alice, "USER", alice.id, { limit: 2 });
      expect(first.body.items).toHaveLength(2);
      expect(first.body.nextCursor).toBeTruthy();

      const second = await list(alice, "USER", alice.id, { limit: 2, cursor: first.body.nextCursor });
      expect(second.body.items).toHaveLength(1);
      expect(second.body.nextCursor).toBeNull();

      const ids = [...first.body.items, ...second.body.items].map((n: any) => n.id);
      expect(new Set(ids).size).toBe(3);
    });

    it("counts unread, and marking read clears them", async () => {
      await like(bob, "USER", bob.id);
      await like(carol, "USER", carol.id);
      expect((await unreadCount(alice, "USER", alice.id)).body).toEqual({ count: 2 });

      const read = await request(app).post("/notifications/read").set(auth(alice.token))
        .send({ profileType: "USER", profileId: alice.id });
      expect(read.status).toBe(200);

      expect((await unreadCount(alice, "USER", alice.id)).body).toEqual({ count: 0 });
      const res = await list(alice, "USER", alice.id);
      expect(res.body.items.every((n: any) => n.readAt)).toBe(true);
    });

    it("leaves notifications newer than `before` unread", async () => {
      await like(bob, "USER", bob.id);
      const [seen] = await rowsFor("USER", alice.id);
      await prisma.notification.create({
        data: {
          type: "FOLLOW", recipientType: "USER", recipientId: alice.id,
          actorType: "USER", actorId: carol.id, dedupeKey: "later-follow",
          createdAt: new Date(seen.createdAt.getTime() + 1_000),
        },
      });

      await request(app).post("/notifications/read").set(auth(alice.token))
        .send({ profileType: "USER", profileId: alice.id, before: seen.createdAt.toISOString() });
      expect((await unreadCount(alice, "USER", alice.id)).body).toEqual({ count: 1 });
    });

    it("hides a notification whose post was deleted", async () => {
      const doomed = await createPost({ uploader: alice, ownerType: "USER", ownerId: alice.id });
      await like(bob, "USER", bob.id, doomed);
      await prisma.post.update({ where: { id: doomed }, data: { deletedAt: new Date() } });

      const res = await list(alice, "USER", alice.id);
      expect(res.body.items).toHaveLength(0);
    });

    it("400s on an unknown profileType", async () => {
      expect((await list(alice, "ADMIN", alice.id)).status).toBe(400);
    });

    it("400s on a malformed `before`", async () => {
      const res = await request(app).post("/notifications/read").set(auth(alice.token))
        .send({ profileType: "USER", profileId: alice.id, before: "yesterday-ish" });
      expect(res.status).toBe(400);
    });
  });
});
