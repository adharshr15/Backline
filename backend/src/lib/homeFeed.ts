import { prisma } from "./prisma";
import { profileSummarySelect, postMediaSelect } from "./prismaSelects";
import { showInclude, withRepostLists } from "./showInclude";
import { likedPostIds } from "./postLikes";
import { mergeFeed, applyRanking, FeedEntry, FeedProfileType } from "./feedMerge";
import { rankFeed, Ranker } from "./ranking";
import { ExploreCursor } from "./exploreCursor";
import { AccountType } from "../../generated/prisma/client";

/**
 * The Home feed: posts and upcoming shows from what a profile follows, newest
 * activity first, like a following-only Instagram home.
 *
 * Three bounded pools, fetched in parallel and pinned to `asOf`:
 *   1. posts owned by a followed profile, in a followed scene, or attached to a
 *      show the graph surfaces (show media, which usually lands after the show,
 *      so that leg has no upcoming-date filter);
 *   2. upcoming shows the graph surfaces, at the time they were announced;
 *   3. upcoming shows reposted by a followed profile, at the time of the repost.
 *
 * mergeFeed() dedupes and orders them; the page is an offset into that list.
 * Pinning means a post uploaded mid-scroll cannot shift the pages -- the same
 * contract as the Explore cursor.
 */

export type ProfileType = "user" | "band" | "venue";

export const isProfileType = (t: unknown): t is ProfileType =>
  t === "user" || t === "band" || t === "venue";

/** Cap on the follow graph read into memory to build the feed queries. */
const FOLLOW_CAP = 1000;
/**
 * Sub-scene follows become one OR leg per scene, so the clause count stays
 * bounded however many facets a profile follows.
 */
const SUB_SCENE_CAP = 20;
const SUB_SCENE_GENRE_CAP = 8;
const POOL_SIZE = 200;
/** The most a merged feed can hold: every pool full, nothing shared. */
export const FEED_MAX_ITEMS = POOL_SIZE * 3;

const DB_TYPE: Record<ProfileType, AccountType> = { user: "USER", band: "BAND", venue: "VENUE" };

/** One followed sub-scene: "Austin", narrowed to the genres followed there. */
export type SubSceneLeg = {
  scene: { id: string; name: string };
  genres: { id: string; slug: string; name: string }[];
};

export type FollowGraph = {
  userIds: string[];
  bandIds: string[];
  venueIds: string[];
  sceneIds: string[];
  subScenes: SubSceneLeg[];
};

const genreIdsOf = (leg: SubSceneLeg) => leg.genres.map(g => g.id);

export const readFollowGraph = async (type: ProfileType, id: string): Promise<FollowGraph> => {
  const followerKey =
    type === "band"  ? { followerBandId: id } :
    type === "venue" ? { followerVenueId: id } :
                       { followerUserId: id };

  const [follows, sceneFollows, facetFollows] = await Promise.all([
    prisma.follow.findMany({
      where: { followerType: DB_TYPE[type], ...followerKey },
      select: { followeeType: true, followeeBandId: true, followeeVenueId: true, followeeUserId: true },
      take: FOLLOW_CAP,
    }),
    prisma.sceneFollow.findMany({
      where: { followerId: id, followerType: type },
      select: { sceneId: true },
      take: FOLLOW_CAP,
    }),
    prisma.subSceneFollow.findMany({
      where: { followerId: id, followerType: type },
      select: {
        scene: { select: { id: true, name: true } },
        genre: { select: { id: true, slug: true, name: true } },
      },
      take: FOLLOW_CAP,
    }),
  ]);

  const graph: FollowGraph = {
    userIds: [], bandIds: [], venueIds: [],
    sceneIds: sceneFollows.map(sf => sf.sceneId),
    subScenes: [],
  };
  for (const f of follows) {
    if (f.followeeType === "BAND" && f.followeeBandId) graph.bandIds.push(f.followeeBandId);
    else if (f.followeeType === "VENUE" && f.followeeVenueId) graph.venueIds.push(f.followeeVenueId);
    else if (f.followeeType === "USER" && f.followeeUserId) graph.userIds.push(f.followeeUserId);
  }

  const whole = new Set(graph.sceneIds);
  const byScene = new Map<string, SubSceneLeg>();
  for (const row of facetFollows) {
    // Following all of Austin strictly supersedes following Austin Hardcore:
    // skip the narrower leg rather than query the same scene twice.
    if (whole.has(row.scene.id)) continue;
    const leg = byScene.get(row.scene.id) ?? { scene: row.scene, genres: [] };
    if (leg.genres.length < SUB_SCENE_GENRE_CAP) leg.genres.push(row.genre);
    byScene.set(row.scene.id, leg);
  }
  // Sorted, then capped: the feed pages by offset over a pinned `asOf`, so the
  // set of legs has to be identical on every page of the same cursor.
  graph.subScenes = [...byScene.values()]
    .sort((a, b) => (a.scene.id < b.scene.id ? -1 : 1))
    .slice(0, SUB_SCENE_CAP);

  return graph;
};

type ShowWhere = NonNullable<NonNullable<Parameters<typeof prisma.show.findMany>[0]>["where"]>;
type PostWhere = NonNullable<NonNullable<Parameters<typeof prisma.post.findMany>[0]>["where"]>;

/**
 * The shows a follow graph surfaces, as a fixed number of clauses (at most nine,
 * plus one per followed sub-scene, itself capped): ids are collected first, never
 * one clause per followed profile.
 * `reposts: false` drops the repost legs -- the Home feed reads those from
 * ShowRepost directly, so it knows when each happened.
 */
export const showSourceWhere = (g: FollowGraph, { reposts = true } = {}): ShowWhere[] => {
  const repostedBy = (reposterType: FeedProfileType, ids: string[]): ShowWhere =>
    ({ reposts: { some: { reposterType, reposterId: { in: ids } } } });

  const or: ShowWhere[] = [];
  if (g.sceneIds.length) or.push({ sceneId: { in: g.sceneIds } });
  if (g.bandIds.length) {
    or.push({ createdByBandId: { in: g.bandIds } }, { bands: { some: { bandId: { in: g.bandIds } } } });
    if (reposts) or.push(repostedBy("BAND", g.bandIds));
  }
  if (g.venueIds.length) {
    or.push({ venueId: { in: g.venueIds } }, { createdByVenueId: { in: g.venueIds } });
    if (reposts) or.push(repostedBy("VENUE", g.venueIds));
  }
  if (g.userIds.length) {
    or.push({ createdByUserId: { in: g.userIds } });
    if (reposts) or.push(repostedBy("USER", g.userIds));
  }
  // A show's genre is its lineup's, exactly as GET /scenes/:slug/shows derives it.
  for (const leg of g.subScenes) {
    or.push({
      sceneId: leg.scene.id,
      bands: { some: { band: { genres: { some: { genreId: { in: genreIdsOf(leg) } } } } } },
    });
  }
  return or;
};

/** The profile's own posts and shows belong in its feed, as on Instagram. */
const withSelf = (g: FollowGraph, type: ProfileType, id: string): FollowGraph => ({
  ...g,
  userIds: type === "user" ? [...g.userIds, id] : g.userIds,
  bandIds: type === "band" ? [...g.bandIds, id] : g.bandIds,
  venueIds: type === "venue" ? [...g.venueIds, id] : g.venueIds,
});

// POOLS

const ownerSelect = { select: { ...profileSummarySelect, deletedAt: true } } as const;

/**
 * Bands carry their genres so a sub-scene post can name the facet it matched.
 * Nothing leaks: summary() picks the response fields one by one.
 */
const ownerBandSelect = {
  select: { ...profileSummarySelect, deletedAt: true, genres: { select: { genreId: true } } },
} as const;

const feedPostSelect = {
  id: true,
  url: true,
  type: true,
  caption: true,
  uploaderUserId: true,
  ownerUserId: true,
  ownerBandId: true,
  ownerVenueId: true,
  showId: true,
  sceneId: true,
  createdAt: true,
  ownerUser: ownerSelect,
  ownerBand: ownerBandSelect,
  ownerVenue: ownerSelect,
  show: {
    select: { id: true, posterUrl: true, date: true, city: true, state: true, venueName: true, deletedAt: true },
  },
  // The feed card renders the whole carousel.
  media: postMediaSelect,
  _count: { select: { comments: { where: { deletedAt: null } }, likes: true } },
} as const;

const fetchPosts = (g: FollowGraph, asOf: Date) => {
  const or: PostWhere[] = [];
  if (g.userIds.length) or.push({ ownerUserId: { in: g.userIds } });
  if (g.bandIds.length) or.push({ ownerBandId: { in: g.bandIds } });
  if (g.venueIds.length) or.push({ ownerVenueId: { in: g.venueIds } });
  if (g.sceneIds.length) or.push({ sceneId: { in: g.sceneIds } });
  // Posts carry no genre of their own, so a sub-scene post is one whose owning
  // band carries the genre. Accepted consequence: a post owned by a User or a
  // Venue never matches a sub-scene follow on its own -- neither has genres --
  // and arrives only through the show leg below, if the lineup matches.
  for (const leg of g.subScenes) {
    or.push({
      sceneId: leg.scene.id,
      ownerBand: { is: { genres: { some: { genreId: { in: genreIdsOf(leg) } } } } },
    });
  }
  const showLegs = showSourceWhere(g);
  if (showLegs.length) or.push({ show: { is: { deletedAt: null, OR: showLegs } } });

  return prisma.post.findMany({
    where: { deletedAt: null, createdAt: { lte: asOf }, OR: or },
    select: feedPostSelect,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: POOL_SIZE,
  });
};

type PostRow = Awaited<ReturnType<typeof fetchPosts>>[number];

const fetchShowCreations = async (g: FollowGraph, asOf: Date) => {
  const legs = showSourceWhere(g, { reposts: false });
  if (!legs.length) return [];
  return prisma.show.findMany({
    where: { deletedAt: null, date: { gte: asOf }, createdAt: { lte: asOf }, OR: legs },
    select: { id: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: POOL_SIZE,
  });
};

/** Reposts by followed profiles only: the profile's own reposts do not bump its feed. */
const fetchReposts = async (followed: FollowGraph, asOf: Date) => {
  const or: { reposterType: FeedProfileType; reposterId: { in: string[] } }[] = [];
  if (followed.userIds.length) or.push({ reposterType: "USER", reposterId: { in: followed.userIds } });
  if (followed.bandIds.length) or.push({ reposterType: "BAND", reposterId: { in: followed.bandIds } });
  if (followed.venueIds.length) or.push({ reposterType: "VENUE", reposterId: { in: followed.venueIds } });
  if (!or.length) return [];

  return prisma.showRepost.findMany({
    where: { createdAt: { lte: asOf }, OR: or, show: { deletedAt: null, date: { gte: asOf } } },
    select: { showId: true, reposterType: true, reposterId: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: POOL_SIZE,
  });
};

// HYDRATION

type ProfileSummary = { id: string; name: string; profileImageUrl: string | null; accountType: string };

/** Fields picked one by one: nothing about a profile row leaks by default. */
const summary = (p: ProfileSummary | null | undefined): ProfileSummary | null =>
  p ? { id: p.id, name: p.name, profileImageUrl: p.profileImageUrl, accountType: p.accountType } : null;

type GraphSets = {
  users: Set<string>;
  bands: Set<string>;
  venues: Set<string>;
  scenes: Set<string>;
  /** sceneId -> the facets followed there, for labelling a SUB_SCENE item. */
  subScenes: Map<string, SubSceneLeg>;
};

const toSets = (g: FollowGraph): GraphSets => ({
  users: new Set(g.userIds),
  bands: new Set(g.bandIds),
  venues: new Set(g.venueIds),
  scenes: new Set(g.sceneIds),
  subScenes: new Map(g.subScenes.map(leg => [leg.scene.id, leg])),
});

/** The facet an item arrived through: "Austin" + "Hardcore". */
type SubSceneReason = {
  type: "SUB_SCENE";
  scene: { id: string; name: string };
  genre: { slug: string; name: string };
};

export type PostReason = { type: "FOLLOWED" | "SCENE" | "SHOW_MEDIA" } | SubSceneReason;

export type ShowReason =
  | { type: "REPOST"; by: ProfileSummary; othersCount: number }
  | { type: "FOLLOWED"; by: ProfileSummary | null }
  | { type: "SCENE"; scene: { id: string; name: string } }
  | SubSceneReason;

const postReason = (row: PostRow, s: GraphSets): PostReason => {
  const followsOwner =
    (!!row.ownerUserId && s.users.has(row.ownerUserId)) ||
    (!!row.ownerBandId && s.bands.has(row.ownerBandId)) ||
    (!!row.ownerVenueId && s.venues.has(row.ownerVenueId));
  if (followsOwner) return { type: "FOLLOWED" };
  if (row.sceneId && s.scenes.has(row.sceneId)) return { type: "SCENE" };

  const leg = row.sceneId ? s.subScenes.get(row.sceneId) : undefined;
  const owned = row.ownerBand?.genres;
  const hit = leg && owned ? leg.genres.find(g => owned.some(o => o.genreId === g.id)) : undefined;
  if (leg && hit) {
    return { type: "SUB_SCENE", scene: leg.scene, genre: { slug: hit.slug, name: hit.name } };
  }

  // Reached a sub-scene follower through the show leg rather than the owner:
  // "from a show you follow" is the honest label.
  return { type: "SHOW_MEDIA" };
};

const toFeedPost = (row: PostRow, liked: boolean) => {
  const { ownerUser, ownerBand, ownerVenue, show, sceneId, ...rest } = row;
  return {
    ...rest,
    ownerUser: summary(ownerUser),
    ownerBand: summary(ownerBand),
    ownerVenue: summary(ownerVenue),
    // A deleted show is not linked: tapping through would 404.
    show: show && !show.deletedAt
      ? { id: show.id, posterUrl: show.posterUrl, date: show.date, city: show.city, state: show.state, venueName: show.venueName }
      : null,
    likedByViewer: liked,
  };
};

const fetchPageShows = (ids: string[]) =>
  prisma.show.findMany({
    where: { id: { in: ids } },
    include: {
      ...showInclude,
      scene: { select: { id: true, name: true } },
      createdByUser: { select: profileSummarySelect },
      createdByBand: { select: profileSummarySelect },
      createdByVenue: { select: profileSummarySelect },
    },
  });

type PageShow = Awaited<ReturnType<typeof fetchPageShows>>[number];
type ShowEntry = Extract<FeedEntry, { kind: "SHOW" }>;

/**
 * Lineup genres for the shows on this page, so a sub-scene item can name the
 * facet it matched. A separate query because showInclude returns Band scalars
 * only, and it is shared with the show list and detail endpoints -- widening it
 * would change those payloads.
 */
const lineupGenres = async (showIds: string[]): Promise<Map<string, Set<string>>> => {
  const out = new Map<string, Set<string>>();
  if (!showIds.length) return out;

  const rows = await prisma.showBand.findMany({
    where: { showId: { in: showIds } },
    select: { showId: true, band: { select: { genres: { select: { genreId: true } } } } },
  });

  for (const r of rows) {
    const set = out.get(r.showId) ?? new Set<string>();
    for (const g of r.band.genres) set.add(g.genreId);
    out.set(r.showId, set);
  }
  return out;
};

/** One query per profile type, for the reposters a page credits. */
const loadProfiles = async (refs: { type: FeedProfileType; id: string }[]) => {
  const ids = (type: FeedProfileType) => [...new Set(refs.filter(r => r.type === type).map(r => r.id))];
  const find = (type: FeedProfileType): Promise<ProfileSummary[]> => {
    const where = { id: { in: ids(type) }, deletedAt: null };
    const select = profileSummarySelect;
    if (!ids(type).length) return Promise.resolve([]);
    return type === "BAND"  ? prisma.band.findMany({ where, select }) :
           type === "VENUE" ? prisma.venue.findMany({ where, select }) :
                              prisma.user.findMany({ where, select });
  };

  const [users, bands, venues] = await Promise.all([find("USER"), find("BAND"), find("VENUE")]);
  return new Map<string, ProfileSummary>([
    ...users.map(p => [`USER:${p.id}`, p] as const),
    ...bands.map(p => [`BAND:${p.id}`, p] as const),
    ...venues.map(p => [`VENUE:${p.id}`, p] as const),
  ]);
};

const showReason = (
  show: PageShow,
  entry: ShowEntry,
  s: GraphSets,
  profiles: Map<string, ProfileSummary>,
  lineup: Map<string, Set<string>>,
): ShowReason => {
  const latest = entry.reposters[0];
  const reposter = latest && profiles.get(`${latest.type}:${latest.id}`);
  if (reposter) {
    return { type: "REPOST", by: summary(reposter)!, othersCount: entry.reposters.length - 1 };
  }

  const creator = show.createdByBand ?? show.createdByVenue ?? show.createdByUser;
  const followsCreator =
    (!!show.createdByBandId && s.bands.has(show.createdByBandId)) ||
    (!!show.createdByVenueId && s.venues.has(show.createdByVenueId)) ||
    (!!show.createdByUserId && s.users.has(show.createdByUserId));
  if (followsCreator) return { type: "FOLLOWED", by: summary(creator) };

  const band = show.bands.find(b => s.bands.has(b.bandId))?.band;
  if (band) return { type: "FOLLOWED", by: summary(band) };

  if (show.venue && s.venues.has(show.venue.id)) return { type: "FOLLOWED", by: summary(show.venue) };

  if (show.scene && s.scenes.has(show.scene.id)) return { type: "SCENE", scene: show.scene };

  if (show.scene) {
    const leg = s.subScenes.get(show.scene.id);
    const played = lineup.get(show.id);
    const hit = leg && played ? leg.genres.find(g => played.has(g.id)) : undefined;
    if (leg && hit) {
      return { type: "SUB_SCENE", scene: show.scene, genre: { slug: hit.slug, name: hit.name } };
    }
  }

  return { type: "FOLLOWED", by: summary(creator) };
};

const toFeedShow = (show: PageShow) => {
  const { createdByUser, createdByBand, createdByVenue, scene, ...rest } = show;
  return withRepostLists(rest);
};

export type HomeFeedItem =
  | { kind: "POST"; key: string; at: Date; reason: PostReason; post: ReturnType<typeof toFeedPost> }
  | {
      kind: "SHOW";
      key: string;
      at: Date;
      reason: ShowReason;
      creator: ProfileSummary | null;
      show: ReturnType<typeof toFeedShow>;
    };

export const buildHomeFeed = async (
  profile: { type: ProfileType; id: string },
  { asOf, offset }: ExploreCursor,
  limit: number,
  ranker: Ranker = "legacy",
) => {
  const followed = await readFollowGraph(profile.type, profile.id);
  const graph = withSelf(followed, profile.type, profile.id);
  const sets = toSets(graph);

  const [postRows, showRows, repostRows] = await Promise.all([
    fetchPosts(graph, asOf),
    fetchShowCreations(graph, asOf),
    fetchReposts(followed, asOf),
  ]);

  // A deleted profile's posts go with it.
  const posts = postRows.filter(
    row => !(row.ownerUser?.deletedAt || row.ownerBand?.deletedAt || row.ownerVenue?.deletedAt),
  );

  const merged = mergeFeed(
    posts.map(p => ({ id: p.id, at: p.createdAt })),
    showRows.map(s => ({ id: s.id, at: s.createdAt })),
    repostRows.map(r => ({
      showId: r.showId,
      reposterType: r.reposterType as FeedProfileType,
      reposterId: r.reposterId,
      at: r.createdAt,
    })),
  );

  // Learned order: the ranking service reorders exactly this pool (it cannot add
  // to it), the same for every page of an asOf-pinned scroll. Any failure keeps
  // the newest-first order.
  let ordered = merged;
  let used: Ranker = "legacy";
  if (ranker === "learned" && merged.length) {
    const ranked = await rankFeed(
      { type: profile.type, id: profile.id },
      merged.map(e => `${e.kind.toLowerCase()}:${e.id}`),
    );
    if (ranked) {
      ordered = applyRanking(merged, ranked.map(h => `${h.type}:${h.id}`));
      used = "learned";
    }
  } else if (ranker === "learned") {
    used = "learned";
  }
  const page = ordered.slice(offset, offset + limit);

  const postIds = page.filter(e => e.kind === "POST").map(e => e.id);
  const showEntries = page.filter((e): e is ShowEntry => e.kind === "SHOW");

  const [liked, shows, profiles, lineup] = await Promise.all([
    likedPostIds(postIds, DB_TYPE[profile.type], profile.id),
    showEntries.length ? fetchPageShows(showEntries.map(e => e.id)) : Promise.resolve([]),
    loadProfiles(showEntries.flatMap(e => (e.reposters[0] ? [e.reposters[0]] : []))),
    // Only when a sub-scene leg could be the reason for anything on this page.
    sets.subScenes.size
      ? lineupGenres(showEntries.map(e => e.id))
      : Promise.resolve(new Map<string, Set<string>>()),
  ]);

  const postById = new Map(posts.map(p => [p.id, p]));
  const showById = new Map(shows.map(s => [s.id, s]));

  const items = page.flatMap((entry): HomeFeedItem[] => {
    if (entry.kind === "POST") {
      const row = postById.get(entry.id)!;
      return [{
        kind: "POST",
        key: entry.key,
        at: entry.at,
        reason: postReason(row, sets),
        post: toFeedPost(row, liked.has(row.id)),
      }];
    }

    const show = showById.get(entry.id);
    if (!show) return [];
    return [{
      kind: "SHOW",
      key: entry.key,
      at: entry.at,
      reason: showReason(show, entry, sets, profiles, lineup),
      creator: summary(show.createdByBand ?? show.createdByVenue ?? show.createdByUser),
      show: toFeedShow(show),
    }];
  });

  return { items, nextOffset: offset + page.length, total: merged.length, ranker: used };
};
