import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { resetDatabase, registerUser, auth, futureDate, TestUser } from "./helpers";

/**
 * A post carries up to ten slides, photos and videos mixed, in the order they
 * were uploaded. Slide 0 doubles as Post.url/type so grids, Explore and
 * notifications keep reading a single cover.
 */
describe("post carousels", () => {
  let alice: TestUser;

  type UploadFile = { filename: string; contentType: string };
  const PNG: UploadFile = { filename: "a.png", contentType: "image/png" };
  const JPG: UploadFile = { filename: "b.jpg", contentType: "image/jpeg" };
  const MP4: UploadFile = { filename: "clip.mp4", contentType: "video/mp4" };

  const upload = (files: UploadFile[], fields: Record<string, string> = {}) => {
    let req = request(app)
      .post("/posts")
      .set(auth(alice.token))
      .field("ownerType", "USER")
      .field("ownerId", alice.id);
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    for (const f of files) req = req.attach("media", Buffer.from(`bytes-${f.filename}`), f);
    return req;
  };

  const slides = (body: any) => body.media.map((m: any) => [m.position, m.type]);
  const counts = async () => ({ posts: await prisma.post.count(), media: await prisma.postMedia.count() });

  beforeAll(async () => {
    await resetDatabase();
    alice = await registerUser({ username: "alice_carousel", name: "Alice", city: "Houston", state: "TX" });
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("POST /posts", () => {
    it("stores every slide in upload order and uses the first as the cover", async () => {
      const res = await upload([JPG, MP4, PNG]);

      expect(res.status).toBe(201);
      expect(slides(res.body)).toEqual([[0, "PHOTO"], [1, "VIDEO"], [2, "PHOTO"]]);
      expect(res.body.media[1].url).toMatch(/^\/uploads\/.+\.mp4$/);
      expect(res.body.url).toBe(res.body.media[0].url);
      expect(res.body.type).toBe("PHOTO");
      expect(res.body._count.media).toBe(3);
    });

    it("makes a video-first carousel a VIDEO post", async () => {
      const res = await upload([MP4, PNG]);

      expect(res.status).toBe(201);
      expect(res.body.type).toBe("VIDEO");
      expect(res.body.url).toBe(res.body.media[0].url);
    });

    it("still accepts a single file", async () => {
      const res = await upload([PNG]);

      expect(res.status).toBe(201);
      expect(slides(res.body)).toEqual([[0, "PHOTO"]]);
    });

    it("types each slide from its extension, not the client's type field", async () => {
      const res = await upload([PNG], { type: "VIDEO" });

      expect(res.status).toBe(201);
      expect(res.body.type).toBe("PHOTO");
      expect(slides(res.body)).toEqual([[0, "PHOTO"]]);
    });

    it("accepts ten files", async () => {
      const res = await upload(Array.from({ length: 10 }, () => PNG));

      expect(res.status).toBe(201);
      expect(res.body.media).toHaveLength(10);
    });

    it("refuses an eleventh file and writes nothing", async () => {
      const before = await counts();
      const res = await upload(Array.from({ length: 11 }, () => PNG));

      expect(res.status).toBe(400);
      expect(await counts()).toEqual(before);
    });

    it("refuses a post with no files", async () => {
      const res = await upload([]);
      expect(res.status).toBe(400);
    });

    it("refuses the whole post when any one file is not allowed", async () => {
      const before = await counts();
      const res = await upload([PNG, { filename: "payload.html", contentType: "image/png" }]);

      expect(res.status).toBe(400);
      expect(await counts()).toEqual(before);
    });
  });

  describe("reads", () => {
    let postId: string;
    let showId: string;

    beforeAll(async () => {
      const show = await request(app)
        .post("/shows")
        .set(auth(alice.token))
        .send({
          date: futureDate(),
          doors: futureDate(),
          city: "Houston",
          state: "TX",
          country: "USA",
          creatorUserId: alice.id,
        });
      showId = show.body.id;

      const res = await upload([PNG, MP4, JPG], { showId });
      expect(res.status).toBe(201);
      postId = res.body.id;
    });

    const expectCarousel = (post: any) => {
      expect(post).toBeDefined();
      expect(slides(post)).toEqual([[0, "PHOTO"], [1, "VIDEO"], [2, "PHOTO"]]);
      expect(post.url).toBe(post.media[0].url);
    };

    it("returns the slides on GET /posts/:id", async () => {
      const res = await request(app).get(`/posts/${postId}`);
      expect(res.status).toBe(200);
      expectCarousel(res.body);
    });

    it("returns the slides in a profile's posts", async () => {
      const res = await request(app).get(`/posts?ownerType=USER&ownerId=${alice.id}`);
      expect(res.status).toBe(200);
      expectCarousel(res.body.find((p: any) => p.id === postId));
    });

    it("returns the slides in a show's gallery", async () => {
      const res = await request(app).get(`/shows/${showId}/posts`);
      expect(res.status).toBe(200);
      expectCarousel(res.body.find((p: any) => p.id === postId));
    });

    it("returns the slides in the Home feed", async () => {
      const res = await request(app)
        .get(`/feed?profileType=user&profileId=${alice.id}&limit=30`)
        .set(auth(alice.token));
      expect(res.status).toBe(200);

      const item = res.body.items.find((i: any) => i.kind === "POST" && i.post.id === postId);
      expectCarousel(item?.post);
    });

    it("hides every slide along with a deleted post", async () => {
      const del = await request(app).delete(`/posts/${postId}`).set(auth(alice.token));
      expect(del.status).toBe(200);

      const res = await request(app).get(`/posts/${postId}`);
      expect(res.status).toBe(404);
    });
  });
});
