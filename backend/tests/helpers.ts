import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { syncGenreSeed } from "../src/lib/genres";

export interface TestUser {
  id: string;
  token: string;
  username: string;
  email: string;
  password: string;
}

/**
 * Truncate every table the API writes to, in FK-safe order.
 * Suites share one database and run serially (see vitest.config.ts).
 */
export const resetDatabase = async () => {
  await prisma.notification.deleteMany();
  await prisma.postLike.deleteMany();
  await prisma.postComment.deleteMany();
  await prisma.postMedia.deleteMany();
  await prisma.post.deleteMany();
  await prisma.listingMedia.deleteMany();
  await prisma.listingSave.deleteMany();
  await prisma.listing.deleteMany();
  await prisma.message.deleteMany();
  await prisma.conversationInvite.deleteMany();
  await prisma.conversationParticipant.deleteMany();
  await prisma.conversation.deleteMany();
  // Before Genre and Scene, which it references and which are cleared last.
  await prisma.subSceneFollow.deleteMany();
  await prisma.sceneFollow.deleteMany();
  await prisma.follow.deleteMany();
  await prisma.showRepost.deleteMany();
  await prisma.showInvite.deleteMany();
  await prisma.showBand.deleteMany();
  await prisma.show.deleteMany();
  await prisma.tourInvite.deleteMany();
  await prisma.bandTour.deleteMany();
  await prisma.tour.deleteMany();
  await prisma.bandInvite.deleteMany();
  await prisma.bandMember.deleteMany();
  await prisma.bandGenre.deleteMany();
  await prisma.band.deleteMany();
  await prisma.venueInvite.deleteMany();
  await prisma.venueRepresentative.deleteMany();
  await prisma.venue.deleteMany();
  await prisma.craftRecommendation.deleteMany();
  await prisma.userCraft.deleteMany();
  await prisma.user.deleteMany();
  // Genre and Scene are self-referencing with onDelete: Restrict, so a parent
  // cannot be deleted while a child points at it. Detach first, then delete.
  await prisma.genre.updateMany({ data: { parentId: null } });
  await prisma.genre.deleteMany();
  await prisma.scene.updateMany({ data: { parentId: null } });
  await prisma.scene.deleteMany();
};

let seq = 0;

/** Register a user through the real endpoint and return their id + token. */
export const registerUser = async (overrides: Partial<{
  name: string; username: string; email: string; password: string;
  city: string; state: string; country: string;
}> = {}): Promise<TestUser> => {
  seq += 1;
  const username = overrides.username ?? `user${seq}_${Date.now()}`;
  const email = overrides.email ?? `${username}@test.com`;
  const password = overrides.password ?? "password123";

  const res = await request(app).post("/auth/register").send({
    name: overrides.name ?? `User ${seq}`,
    username,
    email,
    password,
    city: overrides.city ?? "Austin",
    state: overrides.state ?? "TX",
    country: overrides.country ?? "USA",
  });

  if (res.status !== 201) {
    throw new Error(`registerUser failed (${res.status}): ${JSON.stringify(res.body)}`);
  }

  return { id: res.body.user.id, token: res.body.token, username, email, password };
};

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Create a band with `owner` as its MANAGER. */
export const createBand = async (owner: TestUser, name = `Band ${++seq}`) => {
  const res = await request(app)
    .post("/bands")
    .set(auth(owner.token))
    .send({ name, city: "Austin", state: "TX", country: "USA" });

  if (res.status !== 201) {
    throw new Error(`createBand failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body.id as string;
};

/** Create a venue with `owner` as its MANAGER representative. */
export const createVenue = async (owner: TestUser, name = `Venue ${++seq}`) => {
  const res = await request(app)
    .post("/venues")
    .set(auth(owner.token))
    .send({ name, city: "Austin", state: "TX", country: "USA" });

  if (res.status !== 201) {
    throw new Error(`createVenue failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body.id as string;
};

export const futureDate = (daysAhead = 30) =>
  new Date(Date.now() + daysAhead * 86_400_000).toISOString();

/**
 * Scene / genre fixtures.
 *
 * Heads up: registerUser, createBand and createVenue all default to Austin, TX.
 * Once the write paths stamp sceneId, every suite that registers anyone creates
 * an "Austin, TX" scene as a side effect. Assert on a specific slug, never on a
 * total scene count.
 */
export const createScene = async (overrides: Partial<{
  city: string; state: string; country: string; slug: string;
  name: string; isCurated: boolean; latitude: number; longitude: number;
}> = {}) => {
  const city = overrides.city ?? "Houston";
  const state = overrides.state ?? "TX";

  const scene = await prisma.scene.create({
    data: {
      slug: overrides.slug ?? `${city}-${state}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name: overrides.name ?? city,
      city,
      state,
      country: overrides.country ?? "USA",
      isCurated: overrides.isCurated ?? false,
      latitude: overrides.latitude ?? null,
      longitude: overrides.longitude ?? null,
    },
  });
  return scene.id;
};

/**
 * Seed the real taxonomy. Call in beforeAll for any suite that touches genres --
 * it goes through the same syncGenreSeed() the production script uses, so the
 * test taxonomy can never drift from the shipped one.
 */
export const seedGenres = async () => {
  await syncGenreSeed();
};

export const createGenre = async (slug: string, name?: string, parentSlug?: string) => {
  const parent = parentSlug
    ? await prisma.genre.findUnique({ where: { slug: parentSlug } })
    : null;

  const genre = await prisma.genre.create({
    data: {
      slug,
      name: name ?? slug,
      parentId: parent?.id ?? null,
    },
  });
  return genre.id;
};

/** Set a user's crafts through the real endpoint. */
export const setCrafts = async (
  user: TestUser,
  crafts: { craft: string; forHire?: boolean; headline?: string }[],
) => {
  const res = await request(app)
    .put(`/users/me/crafts`)
    .set(auth(user.token))
    .send({ crafts });

  if (res.status !== 200) {
    throw new Error(`setCrafts failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body.crafts as { craft: string; forHire: boolean; headline: string | null }[];
};

/**
 * Insert a post row directly. POST /posts is multipart and writes a file to
 * uploads/; ranking tests only need rows. Stamping through the real endpoint is
 * covered in scene-stamp.test.ts.
 */
export const createPost = async (opts: {
  uploader: TestUser;
  ownerType: "USER" | "BAND" | "VENUE";
  ownerId: string;
  sceneId?: string | null;
  showId?: string;
  caption?: string;
  createdAt?: Date;
  deletedAt?: Date;
  /** Carousel slides to create; slide 0 doubles as the cover, as in POST /posts. */
  mediaCount?: number;
}) => {
  const owner =
    opts.ownerType === "BAND" ? { ownerBandId: opts.ownerId } :
    opts.ownerType === "VENUE" ? { ownerVenueId: opts.ownerId } :
                                 { ownerUserId: opts.ownerId };

  const base = `/uploads/test-post-${++seq}`;
  const slides = Array.from({ length: opts.mediaCount ?? 1 }, (_, position) => ({
    url: position === 0 ? `${base}.jpg` : `${base}-${position}.jpg`,
    type: "PHOTO" as const,
    position,
  }));

  const post = await prisma.post.create({
    data: {
      url: slides[0].url,
      type: "PHOTO",
      media: { create: slides },
      caption: opts.caption ?? null,
      uploaderUserId: opts.uploader.id,
      sceneId: opts.sceneId ?? null,
      showId: opts.showId ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      deletedAt: opts.deletedAt ?? null,
      ...owner,
    },
  });
  return post.id;
};

/**
 * Insert a listing row directly. POST /listings is multipart; save/browse tests
 * only need rows.
 */
export const createListing = async (opts: {
  ownerType: "USER" | "BAND" | "VENUE";
  ownerId: string;
  title?: string;
  status?: "ACTIVE" | "CLAIMED" | "CLOSED";
  deletedAt?: Date;
}) => {
  const owner =
    opts.ownerType === "BAND" ? { createdByBandId: opts.ownerId } :
    opts.ownerType === "VENUE" ? { createdByVenueId: opts.ownerId } :
                                 { createdByUserId: opts.ownerId };

  const listing = await prisma.listing.create({
    data: {
      title: opts.title ?? `Listing ${++seq}`,
      description: "Test gear",
      city: "Austin",
      state: "TX",
      status: opts.status ?? "ACTIVE",
      deletedAt: opts.deletedAt ?? null,
      ...owner,
    },
  });
  return listing.id;
};

/** Tag a band with genres by slug, in order (position 0 = primary). */
export const attachGenres = async (bandId: string, slugs: string[]) => {
  const genres = await prisma.genre.findMany({ where: { slug: { in: slugs } } });
  const bySlug = new Map(genres.map(g => [g.slug, g.id]));

  await prisma.bandGenre.createMany({
    data: slugs.flatMap((slug, position) => {
      const genreId = bySlug.get(slug);
      return genreId ? [{ bandId, genreId, position }] : [];
    }),
    skipDuplicates: true,
  });
};
