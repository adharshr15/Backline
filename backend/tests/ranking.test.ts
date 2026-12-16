import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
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
  createListing,
  seedGenres,
  attachGenres,
  futureDate,
  TestUser,
} from "./helpers";

/**
 * The learned rankers (ranking/backline_rank/api) behind GET /search and GET /feed.
 *
 * The service only returns ranked (type, id, score); Express must keep every
 * visibility rule, hydrate with its own selects, and fall back to the heuristic
 * ranking whenever the service is unset, failing, slow or returns garbage.
 */

type Reply = { status?: number; body?: unknown; raw?: string; delayMs?: number };
type Call = { path: string; body: any };

/** A stand-in ranking service on a random local port. */
const startStub = async (reply: (call: Call) => Reply) => {
  const calls: Call[] = [];
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", c => (data += c));
    req.on("end", () => {
      const call = { path: req.url ?? "", body: data ? JSON.parse(data) : null };
      calls.push(call);
      const r = reply(call);
      setTimeout(() => {
        res.writeHead(r.status ?? 200, { "Content-Type": "application/json" });
        res.end(r.raw ?? JSON.stringify(r.body ?? {}));
      }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, calls, close: () => new Promise(r => server.close(r)) };
};

let stub: Awaited<ReturnType<typeof startStub>> | null = null;
const useStub = async (reply: (call: Call) => Reply) => {
  stub = await startStub(reply);
  process.env.RANKING_URL = stub.url;
  return stub;
};

afterEach(async () => {
  delete process.env.RANKING_URL;
  if (stub) await stub.close();
  stub = null;
});

const ids = (body: any) => body.results.map((r: any) => `${r.type}:${r.id}`);

describe("GET /search with the learned ranker", () => {
  let alice: TestUser;
  let bob: TestUser;
  let band: string;
  let deletedBand: string;
  let venue: string;
  let upcomingShow: string;
  let pastShow: string;
  let listing: string;
  let closedListing: string;
  let scene: string;

  const get = (qs: string) => request(app).get(`/search?${qs}`).set(auth(alice.token));

  beforeAll(async () => {
    await resetDatabase();
    await seedGenres();
    alice = await registerUser({ username: "lumenfan", name: "Alice Viewer", city: "Austin", state: "TX" });
    bob = await registerUser({ username: "lumenbob", name: "Lumen Bob", city: "Austin", state: "TX" });

    band = await createBand(alice, "Lumen Arc");
    await attachGenres(band, ["shoegaze"]);
    deletedBand = await createBand(alice, "Lumen Gone");
    await prisma.band.update({ where: { id: deletedBand }, data: { deletedAt: new Date() } });
    venue = await createVenue(alice, "Lumen Room");
    upcomingShow = (await prisma.show.create({
      data: { date: futureDate(10), doors: futureDate(10), city: "Austin", state: "TX", country: "USA", venueId: venue },
    })).id;
    pastShow = (await prisma.show.create({
      data: { date: new Date(Date.now() - 86_400_000), doors: new Date(Date.now() - 86_400_000),
              city: "Austin", state: "TX", country: "USA", venueName: "Lumen Past" },
    })).id;
    listing = await createListing({ ownerType: "USER", ownerId: alice.id, title: "Lumen bass amp" });
    closedListing = await createListing({ ownerType: "USER", ownerId: alice.id, title: "Lumen old amp", status: "CLOSED" });
    scene = (await createScene({ city: "Lumenville", state: "TX", slug: "lumenville-tx" })).toString();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // --- the legacy path learns listings too ---------------------------------------------

  it("legacy search finds active listings by title and counts them", async () => {
    const res = await get("q=lumen&type=listing&ranker=legacy");
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([`LISTING:${listing}`]);
    expect(res.body.counts.listing).toBe(1);
    expect(res.body.ranker).toBe("legacy");
    expect(res.body.results[0]).toMatchObject({ name: "Lumen bass amp", subtitle: expect.any(String) });
    expect(ids(res.body)).not.toContain(`LISTING:${closedListing}`);
  });

  it("rejects an unknown ranker", async () => {
    const res = await get("q=lumen&ranker=magic");
    expect(res.status).toBe(400);
  });

  it("uses legacy when RANKING_URL is unset, even if learned is asked for", async () => {
    const res = await get("q=lumen&ranker=learned");
    expect(res.status).toBe(200);
    expect(res.body.ranker).toBe("legacy");
  });

  // --- learned path ----------------------------------------------------------------------

  it("orders by the service, drops anything the caller may not see, and hydrates locally", async () => {
    const s = await useStub(() => ({
      body: {
        results: [
          { type: "listing", id: listing, score: 9 },
          { type: "show", id: pastShow, score: 8 },
          { type: "band", id: deletedBand, score: 7 },
          { type: "listing", id: closedListing, score: 6.5 },
          { type: "venue", id: venue, score: 6 },
          { type: "band", id: "nope-not-a-band", score: 5 },
          { type: "band", id: band, score: 4 },
          { type: "show", id: upcomingShow, score: 3 },
          { type: "user", id: bob.id, score: 2 },
        ],
        total: 9,
        counts: { user: 1, band: 3, venue: 1, show: 2, listing: 2 },
        model: "lambdamart",
      },
    }));

    const res = await get("q=lumen&ranker=learned&type=band,venue,show,user,listing&limit=20");
    expect(res.status).toBe(200);
    expect(res.body.ranker).toBe("learned");
    expect(ids(res.body)).toEqual([
      `LISTING:${listing}`, `VENUE:${venue}`, `BAND:${band}`, `SHOW:${upcomingShow}`, `USER:${bob.id}`,
    ]);
    const bandRow = res.body.results.find((r: any) => r.id === band);
    expect(bandRow.genres).toEqual([{ slug: "shoegaze", name: "Shoegaze" }]);

    // The service ranks for the authenticated caller only, never a caller-supplied id.
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0].path).toBe("/search");
    expect(s.calls[0].body).toMatchObject({
      q: "lumen", viewer: { type: "user", id: alice.id }, limit: 20, offset: 0,
    });
    expect(s.calls[0].body.types.sort()).toEqual(["band", "listing", "show", "user", "venue"]);
  });

  it("never returns private user fields on the learned path", async () => {
    await useStub(() => ({ body: { results: [{ type: "user", id: bob.id, score: 1 }], total: 1, counts: {} } }));
    const res = await get("q=lumen&ranker=learned");
    const row = res.body.results.find((r: any) => r.id === bob.id);
    expect(row).toBeDefined();
    for (const k of ["password", "email", "phone", "deletedAt"]) expect(row).not.toHaveProperty(k);
  });

  it("pages through the service's offset and reports hasMore from its total", async () => {
    const s = await useStub(() => ({ body: { results: [{ type: "venue", id: venue, score: 1 }], total: 30, counts: {} } }));
    const res = await get("q=lumen&ranker=learned&page=2&limit=5");
    expect(s.calls[0].body).toMatchObject({ limit: 5, offset: 5 });
    expect(res.body.hasMore).toBe(true);
    expect(res.body.page).toBe(2);
  });

  it("puts scenes whose name starts with the query first on page 1", async () => {
    await useStub(() => ({ body: { results: [{ type: "venue", id: venue, score: 1 }], total: 1, counts: {} } }));
    const res = await get("q=lumenv&ranker=learned");
    expect(ids(res.body)[0]).toMatch(/^SCENE:/);
    expect(res.body.results[0].slug).toBe("lumenville-tx");
  });

  it("defaults to learned when RANKING_URL is set", async () => {
    await useStub(() => ({ body: { results: [], total: 0, counts: {} } }));
    const res = await get("q=zzzz");
    expect(res.body.ranker).toBe("learned");
  });

  it("keeps the heuristic for filters the model was not trained on", async () => {
    const s = await useStub(() => ({ body: { results: [], total: 0, counts: {} } }));
    const res = await get("q=lumen&ranker=learned&genre=shoegaze");
    expect(res.status).toBe(200);
    expect(res.body.ranker).toBe("legacy");
    expect(s.calls).toHaveLength(0);
  });

  // --- fallback ---------------------------------------------------------------------------

  const legacy = async () => (await get("q=lumen&ranker=legacy")).body;

  it.each([
    ["a 500", { status: 500, body: { error: "boom" } }],
    ["malformed JSON", { raw: "{not json" }],
    ["the wrong shape", { body: { results: "nope" } }],
    ["an unknown type", { body: { results: [{ type: "password", id: "x", score: 1 }], total: 1, counts: {} } }],
    ["a timeout", { delayMs: 800, body: { results: [], total: 0, counts: {} } }],
  ])("falls back to the heuristic on %s", async (_label, reply) => {
    const expected = await legacy();
    await useStub(() => reply as Reply);
    const started = Date.now();
    const res = await get("q=lumen&ranker=learned");
    expect(res.status).toBe(200);
    expect(res.body.ranker).toBe("legacy");
    expect(ids(res.body)).toEqual(ids(expected));
    expect(Date.now() - started).toBeLessThan(700);
  });

  it("falls back when the service is unreachable", async () => {
    process.env.RANKING_URL = "http://127.0.0.1:1";
    const res = await get("q=lumen&ranker=learned");
    expect(res.status).toBe(200);
    expect(res.body.ranker).toBe("legacy");
  });
});

describe("GET /feed with the learned ranker", () => {
  let alice: TestUser;
  let bob: TestUser;
  let followed: string;
  let posts: string[];

  const feed = (qs = "") =>
    request(app).get(`/feed?profileType=user&profileId=${alice.id}${qs}`).set(auth(alice.token));
  const keys = (body: any) => body.items.map((i: any) => i.key);

  beforeAll(async () => {
    await resetDatabase();
    alice = await registerUser({ username: "feedviewer" });
    bob = await registerUser({ username: "feedposter" });
    followed = await createBand(bob, "Followed Band");
    await prisma.follow.create({
      data: { followerType: "USER", followerUserId: alice.id, followeeType: "BAND", followeeBandId: followed },
    });
    posts = [];
    for (let i = 0; i < 5; i++) {
      posts.push(await createPost({
        uploader: bob, ownerType: "BAND", ownerId: followed,
        createdAt: new Date(Date.now() - (i + 1) * 60_000),
      }));
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  /** Reverses whatever pool it is sent, so learned order is easy to tell apart. */
  const reverser = () => useStub(call => ({
    body: {
      results: [...call.body.pool].reverse().map((k: string) => {
        const [type, id] = k.split(":");
        return { type, id, score: 1 };
      }),
    },
  }));

  it("chronological without the service, and says so", async () => {
    const res = await feed("&limit=10");
    expect(res.status).toBe(200);
    expect(keys(res.body)).toEqual(posts.map(p => `POST:${p}`));
    expect(res.body.ranker).toBe("legacy");
  });

  it("reorders the same items by the service, sending only the pool it may see", async () => {
    const s = await reverser();
    const res = await feed("&limit=10&ranker=learned");
    expect(res.body.ranker).toBe("learned");
    expect(keys(res.body)).toEqual([...posts].reverse().map(p => `POST:${p}`));
    expect(s.calls[0].path).toBe("/feed");
    expect(s.calls[0].body).toMatchObject({ viewer: { type: "user", id: alice.id }, expand: false });
    expect([...s.calls[0].body.pool].sort()).toEqual(posts.map(p => `post:${p}`).sort());
  });

  it("ignores items the service invents and keeps ones it drops", async () => {
    await useStub(() => ({
      body: { results: [{ type: "post", id: "invented", score: 9 }, { type: "post", id: posts[3], score: 5 }] },
    }));
    const res = await feed("&limit=10&ranker=learned");
    expect(keys(res.body)[0]).toBe(`POST:${posts[3]}`);
    expect([...keys(res.body)].sort()).toEqual(posts.map(p => `POST:${p}`).sort());
  });

  it("pages consistently: the cursor keeps the ranker and pages neither repeat nor skip", async () => {
    await reverser();
    const first = await feed("&limit=2&ranker=learned");
    const second = await feed(`&limit=2&cursor=${first.body.nextCursor}`);
    const third = await feed(`&limit=2&cursor=${second.body.nextCursor}`);
    expect(second.body.ranker).toBe("learned");
    const all = [...keys(first.body), ...keys(second.body), ...keys(third.body)];
    expect(all).toEqual([...posts].reverse().map(p => `POST:${p}`));
  });

  it("falls back to chronological when the service fails", async () => {
    await useStub(() => ({ status: 503, body: {} }));
    const res = await feed("&limit=10&ranker=learned");
    expect(res.status).toBe(200);
    expect(res.body.ranker).toBe("legacy");
    expect(keys(res.body)).toEqual(posts.map(p => `POST:${p}`));
  });

  it("rejects an unknown ranker", async () => {
    expect((await feed("&ranker=magic")).status).toBe(400);
  });

  it("still refuses a profile the caller cannot act as", async () => {
    await reverser();
    const res = await request(app)
      .get(`/feed?profileType=user&profileId=${bob.id}&ranker=learned`)
      .set(auth(alice.token));
    expect(res.status).toBe(403);
    expect(stub!.calls).toHaveLength(0);
  });
});
