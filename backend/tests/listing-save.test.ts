import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { resetDatabase, registerUser, auth, createBand, createVenue, createListing, TestUser } from "./helpers";

/**
 * Saved listings -- any profile (user, band or venue) bookmarking a marketplace
 * listing to come back to later.
 */
describe("listing saves", () => {
  let seller: TestUser; // owns the listings
  let ben: TestUser;    // saves as himself
  let cara: TestUser;   // manages a band and a venue
  let dana: TestUser;   // saved-list ordering / pagination
  let bandId: string;
  let venueId: string;
  let listingId: string;

  const save = (as: TestUser, id: string, saverType: string, saverId: string) =>
    request(app).post(`/listings/${id}/save`).set(auth(as.token)).send({ saverType, saverId });

  const unsave = (as: TestUser, id: string, saverType: string, saverId: string) =>
    request(app).delete(`/listings/${id}/save`).set(auth(as.token)).send({ saverType, saverId });

  const state = (as: TestUser, id: string, saverType: string, saverId: string) =>
    request(app).get(`/listings/${id}/save`).query({ saverType, saverId }).set(auth(as.token));

  const saved = (as: TestUser, query: Record<string, string | number>) =>
    request(app).get("/listings/saved").query(query).set(auth(as.token));

  beforeAll(async () => {
    await resetDatabase();

    seller = await registerUser({ username: "seller_save", name: "Seller" });
    ben = await registerUser({ username: "ben_save", name: "Ben" });
    cara = await registerUser({ username: "cara_save", name: "Cara" });
    dana = await registerUser({ username: "dana_save", name: "Dana" });
    bandId = await createBand(cara);
    venueId = await createVenue(cara);
    listingId = await createListing({ ownerType: "USER", ownerId: seller.id, title: "Fender Twin" });
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("POST /listings/:id/save", () => {
    it("401s without a token", async () => {
      const res = await request(app).post(`/listings/${listingId}/save`)
        .send({ saverType: "USER", saverId: ben.id });
      expect(res.status).toBe(401);
    });

    it("400s on an invalid saverType", async () => {
      const res = await save(ben, listingId, "ADMIN", ben.id);
      expect(res.status).toBe(400);
    });

    it("400s without a saverId", async () => {
      const res = await request(app).post(`/listings/${listingId}/save`).set(auth(ben.token))
        .send({ saverType: "USER" });
      expect(res.status).toBe(400);
    });

    it("saves as yourself", async () => {
      const res = await save(ben, listingId, "USER", ben.id);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ saved: true, saveCount: 1 });
    });

    it("is idempotent", async () => {
      const res = await save(ben, listingId, "USER", ben.id);
      expect(res.status).toBe(201);
      expect(res.body.saveCount).toBe(1);
    });

    it("saves as a band you are in", async () => {
      const res = await save(cara, listingId, "BAND", bandId);
      expect(res.status).toBe(201);
      expect(res.body.saveCount).toBe(2);
    });

    it("saves as a venue you represent", async () => {
      const res = await save(cara, listingId, "VENUE", venueId);
      expect(res.status).toBe(201);
      expect(res.body.saveCount).toBe(3);
    });

    it("404s on a listing that does not exist", async () => {
      const res = await save(ben, "nope", "USER", ben.id);
      expect(res.status).toBe(404);
    });

    it("404s on a soft-deleted listing", async () => {
      const gone = await createListing({ ownerType: "USER", ownerId: seller.id, deletedAt: new Date() });
      const res = await save(ben, gone, "USER", ben.id);
      expect(res.status).toBe(404);
    });
  });

  describe("GET /listings/:id/save", () => {
    it("401s without a token", async () => {
      const res = await request(app).get(`/listings/${listingId}/save`)
        .query({ saverType: "USER", saverId: ben.id });
      expect(res.status).toBe(401);
    });

    it("reports a saved listing", async () => {
      const res = await state(ben, listingId, "USER", ben.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ saved: true, saveCount: 3 });
    });

    it("reports an unsaved listing", async () => {
      const other = await createListing({ ownerType: "USER", ownerId: seller.id });
      const res = await state(ben, other, "USER", ben.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ saved: false, saveCount: 0 });
    });

    it("404s on a listing that does not exist", async () => {
      const res = await state(ben, "nope", "USER", ben.id);
      expect(res.status).toBe(404);
    });
  });

  describe("GET /listings/:id", () => {
    it("exposes the public save count", async () => {
      const res = await request(app).get(`/listings/${listingId}`);
      expect(res.status).toBe(200);
      expect(res.body._count).toEqual({ saves: 3 });
    });
  });

  describe("DELETE /listings/:id/save", () => {
    it("401s without a token", async () => {
      const res = await request(app).delete(`/listings/${listingId}/save`)
        .send({ saverType: "USER", saverId: ben.id });
      expect(res.status).toBe(401);
    });

    it("400s on an invalid saverType", async () => {
      const res = await unsave(ben, listingId, "ADMIN", ben.id);
      expect(res.status).toBe(400);
    });

    it("unsaves", async () => {
      const res = await unsave(ben, listingId, "USER", ben.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ saved: false, saveCount: 2 });

      const after = await state(ben, listingId, "USER", ben.id);
      expect(after.body.saved).toBe(false);
    });

    it("is a no-op when not saved", async () => {
      const res = await unsave(ben, listingId, "USER", ben.id);
      expect(res.status).toBe(200);
      expect(res.body.saveCount).toBe(2);
    });

    it("accepts the saver as query params", async () => {
      const res = await request(app).delete(`/listings/${listingId}/save`)
        .query({ saverType: "BAND", saverId: bandId })
        .set(auth(cara.token));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ saved: false, saveCount: 1 });
    });
  });

  describe("GET /listings/saved", () => {
    let newest: string;
    let closed: string;
    let oldest: string;
    let deleted: string;

    beforeAll(async () => {
      oldest = await createListing({ ownerType: "USER", ownerId: seller.id, title: "Oldest" });
      closed = await createListing({ ownerType: "USER", ownerId: seller.id, title: "Closed", status: "CLOSED" });
      deleted = await createListing({ ownerType: "USER", ownerId: seller.id, title: "Deleted" });
      newest = await createListing({ ownerType: "USER", ownerId: seller.id, title: "Newest" });

      const t0 = Date.now() - 60_000;
      await prisma.listingSave.createMany({
        data: [oldest, closed, deleted, newest].map((id, i) => ({
          listingId: id, saverType: "USER", saverId: dana.id, createdAt: new Date(t0 + i * 1000),
        })),
      });
      await prisma.listing.update({ where: { id: deleted }, data: { deletedAt: new Date() } });
    });

    it("401s without a token", async () => {
      const res = await request(app).get("/listings/saved").query({ saverType: "USER", saverId: dana.id });
      expect(res.status).toBe(401);
    });

    it("400s without a saver", async () => {
      const res = await saved(dana, {});
      expect(res.status).toBe(400);
    });

    it("lists newest save first, keeps closed listings, hides deleted ones", async () => {
      const res = await saved(dana, { saverType: "USER", saverId: dana.id });
      expect(res.status).toBe(200);
      expect(res.body.items.map((l: any) => l.id)).toEqual([newest, closed, oldest]);
      expect(res.body.items[1].status).toBe("CLOSED");
      expect(res.body.nextCursor).toBeNull();
    });

    it("returns owner summaries without private fields", async () => {
      const res = await saved(dana, { saverType: "USER", saverId: dana.id });
      const owner = res.body.items[0].createdByUser;
      expect(owner.id).toBe(seller.id);
      expect(owner).not.toHaveProperty("password");
      expect(owner).not.toHaveProperty("email");
    });

    it("paginates with a cursor", async () => {
      const first = await saved(dana, { saverType: "USER", saverId: dana.id, limit: 2 });
      expect(first.body.items.map((l: any) => l.id)).toEqual([newest, closed]);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await saved(dana, { saverType: "USER", saverId: dana.id, limit: 2, cursor: first.body.nextCursor });
      expect(second.body.items.map((l: any) => l.id)).toEqual([oldest]);
      expect(second.body.nextCursor).toBeNull();
    });

    it("clamps the limit", async () => {
      const ids: string[] = [];
      for (let i = 0; i < 55; i++) ids.push(await createListing({ ownerType: "USER", ownerId: seller.id }));
      await prisma.listingSave.createMany({
        data: ids.map(id => ({ listingId: id, saverType: "VENUE", saverId: venueId })),
      });

      const res = await saved(cara, { saverType: "VENUE", saverId: venueId, limit: 1000 });
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(50);
      expect(res.body.nextCursor).toEqual(expect.any(String));
    });
  });
});
