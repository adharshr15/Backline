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
  futureDate,
  TestUser,
} from "./helpers";

/**
 * POST/DELETE /shows/:id/repost.
 *
 * Reposts moved from three implicit many-to-many joins to timestamped
 * ShowRepost rows, so the Home feed can surface a show when it is reposted.
 * The API shape (repostedByUsers/Bands/Venues id lists) is unchanged.
 */
describe("show reposts", () => {
  let alice: TestUser;
  let mallory: TestUser;
  let aliceBand: string;
  let aliceVenue: string;
  let showId: string;

  const repost = (user: TestUser, body: object, id = showId) =>
    request(app).post(`/shows/${id}/repost`).set(auth(user.token)).send(body);
  const unrepost = (user: TestUser, body: object, id = showId) =>
    request(app).delete(`/shows/${id}/repost`).set(auth(user.token)).send(body);
  const row = (reposterType: string, reposterId: string) =>
    prisma.showRepost.findUnique({
      where: { showId_reposterType_reposterId: { showId, reposterType, reposterId } },
    });

  beforeAll(async () => {
    await resetDatabase();
    alice = await registerUser({ username: "alice_repost" });
    mallory = await registerUser({ username: "mallory_repost" });
    aliceBand = await createBand(alice, "Alice Repost Band");
    aliceVenue = await createVenue(alice, "Alice Repost Venue");

    const show = await prisma.show.create({
      data: {
        date: new Date(futureDate(5)), doors: new Date(futureDate(5)),
        city: "Austin", state: "TX", country: "USA",
      },
    });
    showId = show.id;
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  it("records when a user reposted", async () => {
    const before = Date.now();
    const res = await repost(alice, { reposterType: "user" });
    expect(res.status).toBe(200);

    const saved = await row("USER", alice.id);
    expect(saved).not.toBeNull();
    expect(saved!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1_000);
  });

  it("409s on a duplicate repost", async () => {
    const res = await repost(alice, { reposterType: "user" });
    expect(res.status).toBe(409);
  });

  it("reposts as a band the caller is in", async () => {
    const res = await repost(alice, { reposterType: "band", reposterBandId: aliceBand });
    expect(res.status).toBe(200);
    expect(await row("BAND", aliceBand)).not.toBeNull();
  });

  it("refuses to repost as a band the caller is not in", async () => {
    const res = await repost(mallory, { reposterType: "band", reposterBandId: aliceBand });
    expect(res.status).toBe(403);
  });

  it("refuses to repost as a venue the caller does not represent", async () => {
    const res = await repost(mallory, { reposterType: "venue", reposterVenueId: aliceVenue });
    expect(res.status).toBe(403);
    expect(await row("VENUE", aliceVenue)).toBeNull();
  });

  it("400s without the band id", async () => {
    const res = await repost(alice, { reposterType: "band" });
    expect(res.status).toBe(400);
  });

  it("404s for a missing show", async () => {
    const res = await repost(alice, { reposterType: "user" }, "no-such-show");
    expect(res.status).toBe(404);
  });

  it("keeps the repostedBy id lists on GET /shows/:id", async () => {
    const res = await request(app).get(`/shows/${showId}`);
    expect(res.status).toBe(200);
    expect(res.body.repostedByUsers).toEqual([{ id: alice.id }]);
    expect(res.body.repostedByBands).toEqual([{ id: aliceBand }]);
    expect(res.body.repostedByVenues).toEqual([]);
    expect(res.body.reposts).toBeUndefined();
  });

  it("refuses to remove another venue's repost", async () => {
    await repost(alice, { reposterType: "venue", reposterVenueId: aliceVenue });
    const res = await unrepost(mallory, { reposterType: "venue", reposterVenueId: aliceVenue });

    expect(res.status).toBe(403);
    expect(await row("VENUE", aliceVenue)).not.toBeNull();
  });

  it("removes the caller's own repost", async () => {
    const res = await unrepost(alice, { reposterType: "user" });
    expect(res.status).toBe(200);
    expect(await row("USER", alice.id)).toBeNull();
  });

  it("404s when unreposting a missing show", async () => {
    const res = await unrepost(alice, { reposterType: "user" }, "no-such-show");
    expect(res.status).toBe(404);
  });
});
