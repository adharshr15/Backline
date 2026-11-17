import 'dotenv/config';
import { prisma } from '../lib/prisma';
import { fail } from '../middlewares/error.middleware';
import { AuthRequest } from '../middlewares/auth.middleware';
import { Response } from 'express';
import { Craft } from '../../generated/prisma/enums';
import { stateSpellings } from '../lib/scenes';
import { clampLimit, parsePage, parseCsv, parseBool, parseText } from '../lib/query';
import {
  defaultRanker,
  parseRanker,
  rankSearch,
  Ranker,
  SearchRankType,
} from '../lib/ranking';

const SEARCH_TYPES = ['user', 'band', 'venue', 'show', 'scene', 'listing'] as const;
type SearchType = (typeof SEARCH_TYPES)[number];

const MAX_LIMIT = 50;
/**
 * Offset pagination over an in-memory merge is only correct while each type
 * over-fetches to the full offset. Past page 5 that stops being cheap, and nobody
 * pages a search box that far. An honest 400 beats silently wrong results.
 */
const MAX_PAGE = 5;

/** Lower is better. Keeps the ordering stable when scores tie. */
const TYPE_PRIORITY: Record<SearchType, number> = {
  band: 0,
  venue: 1,
  user: 2,
  show: 3,
  scene: 4,
  listing: 5,
};

type Result = {
  id: string;
  type: Uppercase<SearchType>;
  accountType: string | null;
  name: string;
  subtitle: string;
  profileImageUrl: string | null;
  city?: string | null;
  state?: string | null;
  slug?: string;
  date?: Date;
  genres?: { slug: string; name: string }[];
  crafts?: { craft: string; forHire: boolean }[];
  price?: number | null;
  kind?: string;
  score: number;
};

/**
 * Relevance. Everything reached here already matched `contains`, so the floor is
 * a substring hit; exact and prefix matches are promoted above it, and local
 * results above distant ones.
 */
const score = (
  name: string,
  q: string,
  sameCity: boolean,
  sameState: boolean,
  hasImage: boolean,
) => {
  const n = name.toLowerCase();
  const t = q.toLowerCase();

  let s = n === t ? 100 : n.startsWith(t) ? 60 : 30;
  if (sameCity) s += 15;
  else if (sameState) s += 8;
  if (hasImage) s += 5;
  return s;
};

const craftLabel = (craft: string) =>
  craft
    .toLowerCase()
    .split('_')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

const placeLabel = (city?: string | null, state?: string | null) =>
  city && state ? `${city}, ${state}` : city || state || '';

// SELECTS -- one per type, shared by the heuristic and learned paths so both
// return exactly the same fields.

const userSelect = {
  id: true,
  name: true,
  username: true,
  city: true,
  state: true,
  profileImageUrl: true,
  accountType: true,
  crafts: { select: { craft: true, forHire: true }, orderBy: { position: 'asc' as const } },
} as const;

const bandSelect = {
  id: true,
  name: true,
  city: true,
  state: true,
  profileImageUrl: true,
  accountType: true,
  genres: {
    select: { genre: { select: { slug: true, name: true } } },
    orderBy: { position: 'asc' as const },
  },
} as const;

const venueSelect = {
  id: true,
  name: true,
  city: true,
  state: true,
  profileImageUrl: true,
  accountType: true,
} as const;

const showSelect = {
  id: true,
  date: true,
  city: true,
  state: true,
  posterUrl: true,
  venueName: true,
  venue: { select: { name: true } },
} as const;

const sceneSelect = { id: true, slug: true, name: true, city: true, state: true, imageUrl: true } as const;

const listingSelect = {
  id: true,
  title: true,
  kind: true,
  price: true,
  category: true,
  coverUrl: true,
  city: true,
  state: true,
} as const;

// Visibility: exactly what each type's own list endpoint would show.
const visibleShow = () => ({ deletedAt: null, date: { gte: new Date() } });
const visibleListing = { deletedAt: null, status: 'ACTIVE' as const };

type Rows = {
  user: { id: string; name: string; username: string; city: string | null; state: string | null; profileImageUrl: string | null; accountType: unknown; crafts: { craft: string; forHire: boolean }[] };
  band: { id: string; name: string; city: string | null; state: string | null; profileImageUrl: string | null; accountType: unknown; genres: { genre: { slug: string; name: string } }[] };
  venue: { id: string; name: string; city: string | null; state: string | null; profileImageUrl: string | null; accountType: unknown };
  show: { id: string; date: Date; city: string | null; state: string | null; posterUrl: string | null; venueName: string | null; venue: { name: string } | null };
  scene: { id: string; slug: string; name: string; city: string | null; state: string | null; imageUrl: string | null };
  listing: { id: string; title: string; kind: string; price: number | null; category: string | null; coverUrl: string | null; city: string; state: string | null };
};

/** Turns a row into a Result. `rank` is the heuristic score unless a ranker supplies one. */
type Scorer = (name: string, city?: string | null, state?: string | null, hasImage?: boolean) => number;

const toResult = {
  user: (u: Rows['user'], rank: Scorer): Result => ({
    id: u.id,
    type: 'USER',
    accountType: u.accountType as string,
    name: u.name,
    subtitle: u.crafts.length
      ? `${craftLabel(u.crafts[0].craft)}${u.crafts.some(c => c.forHire) ? ' · For hire' : ''}`
      : `@${u.username}`,
    profileImageUrl: u.profileImageUrl,
    city: u.city,
    state: u.state,
    crafts: u.crafts,
    score: rank(u.name, u.city, u.state, !!u.profileImageUrl),
  }),
  band: (b: Rows['band'], rank: Scorer): Result => {
    const genres = b.genres.map(g => g.genre);
    const genreLabel = genres[0]?.name ?? 'Band';
    const place = placeLabel(b.city, b.state);
    return {
      id: b.id,
      type: 'BAND',
      accountType: b.accountType as string,
      name: b.name,
      subtitle: place ? `${genreLabel} · ${place}` : genreLabel,
      profileImageUrl: b.profileImageUrl,
      city: b.city,
      state: b.state,
      genres,
      score: rank(b.name, b.city, b.state, !!b.profileImageUrl),
    };
  },
  venue: (v: Rows['venue'], rank: Scorer): Result => ({
    id: v.id,
    type: 'VENUE',
    accountType: v.accountType as string,
    name: v.name,
    subtitle: placeLabel(v.city, v.state) || 'Venue',
    profileImageUrl: v.profileImageUrl,
    city: v.city,
    state: v.state,
    score: rank(v.name, v.city, v.state, !!v.profileImageUrl),
  }),
  show: (s: Rows['show'], rank: Scorer): Result => {
    const name = s.venue?.name ?? s.venueName ?? s.city ?? 'Show';
    const when = s.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    return {
      id: s.id,
      type: 'SHOW',
      accountType: null,
      name,
      subtitle: `${when} · ${placeLabel(s.city, s.state)}`,
      profileImageUrl: s.posterUrl,
      city: s.city,
      state: s.state,
      date: s.date,
      score: rank(name, s.city, s.state, !!s.posterUrl),
    };
  },
  scene: (s: Rows['scene'], rank: Scorer): Result => ({
    id: s.id,
    type: 'SCENE',
    accountType: null,
    name: s.name,
    subtitle: placeLabel(s.city, s.state),
    profileImageUrl: s.imageUrl,
    city: s.city,
    state: s.state,
    slug: s.slug,
    score: rank(s.name, s.city, s.state, !!s.imageUrl),
  }),
  listing: (l: Rows['listing'], rank: Scorer): Result => {
    const what = l.kind === 'RENT' ? 'For rent' : l.kind === 'SALE' ? 'For sale' : 'Listing';
    const parts = [what, l.price != null ? `$${l.price}` : null, placeLabel(l.city, l.state) || null];
    return {
      id: l.id,
      type: 'LISTING',
      accountType: null,
      name: l.title,
      subtitle: parts.filter(Boolean).join(' · '),
      profileImageUrl: l.coverUrl,
      city: l.city,
      state: l.state,
      price: l.price,
      kind: l.kind,
      score: rank(l.title, l.city, l.state, !!l.coverUrl),
    };
  },
};

const emptyCounts = () => ({ user: 0, band: 0, venue: 0, show: 0, scene: 0, listing: 0 });

/**
 * The learned path: the ranking service orders ids, this re-applies visibility
 * and hydrates. Returns null when the service is unavailable, so the caller
 * falls back to the heuristic.
 */
const learnedSearch = async (opts: {
  userId: string;
  q: string;
  types: SearchType[];
  city?: string;
  state?: string;
  locationWhere: any;
  page: number;
  limit: number;
}) => {
  const { userId, q, types, city, state, locationWhere, page, limit } = opts;
  const rankTypes = types.filter((t): t is SearchRankType => t !== 'scene');
  const offset = (page - 1) * limit;

  const ranked = rankTypes.length
    ? await rankSearch({ q, viewer: { type: 'user', id: userId }, types: rankTypes, city, state, limit, offset })
    : { hits: [], total: 0, counts: {} };
  if (!ranked) return null;

  const idsOf = (t: SearchRankType) => ranked.hits.filter(h => h.type === t).map(h => h.id);
  const byType = <T extends { id: string }>(rows: T[]) => new Map(rows.map(r => [r.id, r]));
  const some = <T>(ids: string[], load: () => Promise<T[]>) => (ids.length ? load() : Promise.resolve([] as T[]));

  // Scenes are not in the learned index (there are a handful per state): a
  // scene whose name starts with the query leads page 1, as a destination.
  const wantsScenes = types.includes('scene') && page === 1;

  const [users, bands, venues, shows, listings, scenes] = await Promise.all([
    some(idsOf('user'), () => prisma.user.findMany({ where: { id: { in: idsOf('user') }, deletedAt: null, ...locationWhere }, select: userSelect })),
    some(idsOf('band'), () => prisma.band.findMany({ where: { id: { in: idsOf('band') }, deletedAt: null, ...locationWhere }, select: bandSelect })),
    some(idsOf('venue'), () => prisma.venue.findMany({ where: { id: { in: idsOf('venue') }, deletedAt: null, ...locationWhere }, select: venueSelect })),
    some(idsOf('show'), () => prisma.show.findMany({ where: { id: { in: idsOf('show') }, ...visibleShow(), ...locationWhere }, select: showSelect })),
    some(idsOf('listing'), () => prisma.listing.findMany({ where: { id: { in: idsOf('listing') }, ...visibleListing, ...locationWhere }, select: listingSelect })),
    wantsScenes
      ? prisma.scene.findMany({
          where: {
            deletedAt: null,
            name: { startsWith: q, mode: 'insensitive' },
            ...(state ? { state: { in: stateSpellings(state), mode: 'insensitive' } } : {}),
          },
          select: sceneSelect,
          orderBy: { name: 'asc' },
          take: 3,
        })
      : Promise.resolve([]),
  ]);

  const found = {
    user: byType(users as Rows['user'][]),
    band: byType(bands as Rows['band'][]),
    venue: byType(venues as Rows['venue'][]),
    show: byType(shows as Rows['show'][]),
    listing: byType(listings as Rows['listing'][]),
  };

  const results: Result[] = scenes.map(s => toResult.scene(s as Rows['scene'], () => Number.MAX_SAFE_INTEGER));
  for (const hit of ranked.hits) {
    const row = found[hit.type].get(hit.id);
    if (!row) continue; // deleted, past, closed, out of the filter, or unknown: never shown
    const rank: Scorer = () => hit.score ?? 0;
    results.push((toResult[hit.type] as (r: typeof row, s: Scorer) => Result)(row, rank));
  }

  return {
    results,
    counts: { ...emptyCounts(), ...ranked.counts, scene: scenes.length },
    page,
    limit,
    hasMore: ranked.total > offset + limit,
  };
};

/**
 * GET /search
 *
 * Authenticated. One query across users, bands, venues, shows, scenes and gear
 * listings.
 *
 *   ?q=          required; anything shorter than 1 char returns an empty envelope
 *   ?type=       csv subset of user,band,venue,show,scene,listing
 *   ?city= &state=
 *   ?genre=      csv of slugs, display names or aliases
 *   ?craft=      csv of Craft values      ?forHire=
 *   ?sceneSlug=
 *   ?page=       1..5      ?limit=  1..50
 *   ?ranker=     learned | legacy. Defaults to learned when RANKING_URL is set.
 *                Learned falls back to legacy when the service is unavailable or
 *                a filter it was not trained on (genre, craft, forHire, sceneSlug)
 *                is present; `ranker` in the response says which one answered.
 *
 * Returns an envelope rather than a bare array, so per-type counts and pagination
 * have somewhere to live.
 */
export const search = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const q = parseText(req.query.q, 64);
    const page = parsePage(req.query.page);
    const limit = clampLimit(req.query.limit, 20, MAX_LIMIT);

    if (page > MAX_PAGE) {
      return res.status(400).json({ error: 'Page too deep' });
    }

    const requestedRanker = parseRanker(req.query.ranker);
    if (requestedRanker === null) {
      return res.status(400).json({ error: 'ranker must be learned or legacy' });
    }

    const typeTokens = parseCsv(req.query.type, SEARCH_TYPES.length);
    const invalidTypes = typeTokens.filter(t => !SEARCH_TYPES.includes(t.toLowerCase() as SearchType));
    if (invalidTypes.length) {
      return res.status(400).json({ error: `Invalid type: ${invalidTypes.join(', ')}` });
    }
    const types: SearchType[] = typeTokens.length
      ? (typeTokens.map(t => t.toLowerCase()) as SearchType[])
      : [...SEARCH_TYPES];

    const craftTokens = parseCsv(req.query.craft, 6);
    const validCrafts = Object.values(Craft) as string[];
    const invalidCrafts = craftTokens.filter(c => !validCrafts.includes(c.toUpperCase()));
    if (invalidCrafts.length) {
      return res.status(400).json({ error: `Invalid craft: ${invalidCrafts.join(', ')}` });
    }
    const crafts = craftTokens.map(c => c.toUpperCase() as Craft);
    const forHire = parseBool(req.query.forHire);

    const emptyEnvelope = {
      results: [],
      counts: emptyCounts(),
      page,
      limit,
      hasMore: false,
      ranker: 'legacy' as Ranker,
    };

    if (!q) return res.json(emptyEnvelope);

    const city = parseText(req.query.city);
    const state = parseText(req.query.state);
    const sceneSlug = parseText(req.query.sceneSlug);
    const genreTokens = parseCsv(req.query.genre, 5);

    const contains = { contains: q, mode: 'insensitive' as const };
    const locationWhere: any = {};
    if (city) locationWhere.city = { equals: city, mode: 'insensitive' };
    if (state) locationWhere.state = { in: stateSpellings(state), mode: 'insensitive' };

    // Search is re-issued on every keystroke; a short private cache absorbs the
    // duplicate requests a debounce does not.
    res.set('Cache-Control', 'private, max-age=15');

    const ranker = requestedRanker ?? defaultRanker();
    const trainedFilters =
      !genreTokens.length && !crafts.length && forHire === undefined && !sceneSlug;
    if (ranker === 'learned' && trainedFilters) {
      const learned = await learnedSearch({ userId, q, types, city, state, locationWhere, page, limit });
      if (learned) return res.json({ ...learned, ranker: 'learned' as Ranker });
    }

    // Resolve the scoping filters first: either can make the whole query empty.
    let sceneId: string | undefined;
    if (sceneSlug) {
      const scene = await prisma.scene.findUnique({
        where: { slug: sceneSlug },
        select: { id: true },
      });
      // A filter, not a resource lookup -- unknown slug means no matches, not 404.
      if (!scene) return res.json(emptyEnvelope);
      sceneId = scene.id;
    }

    let genreIds: string[] | undefined;
    if (genreTokens.length) {
      const lowered = genreTokens.map(t => t.toLowerCase());
      const genres = await prisma.genre.findMany({
        where: {
          OR: [
            { slug: { in: lowered } },
            { name: { in: genreTokens, mode: 'insensitive' } },
            { aliases: { hasSome: lowered } },
          ],
        },
        select: { id: true },
      });
      if (genres.length === 0) return res.json(emptyEnvelope);
      genreIds = genres.map(g => g.id);
    }

    // Over-fetch to the end of the requested window so the in-memory merge has
    // enough of every type to slice a correct page. Bounded: 6 types x 260 rows.
    const fetch = page * limit + 10;

    const wants = (t: SearchType) => types.includes(t);

    // Genre and craft filters are type-specific; asking for them excludes the
    // types they cannot apply to, rather than returning unfiltered noise.
    const includeUsers = wants('user') && !genreIds;
    const includeBands = wants('band') && crafts.length === 0 && forHire === undefined;
    const includeVenues =
      wants('venue') && !genreIds && crafts.length === 0 && forHire === undefined;
    const includeShows = wants('show') && crafts.length === 0 && forHire === undefined;
    const includeScenes =
      wants('scene') && !genreIds && crafts.length === 0 && forHire === undefined && !sceneId;
    // Listings carry no scene, genre or craft.
    const includeListings =
      wants('listing') && !genreIds && crafts.length === 0 && forHire === undefined && !sceneId;

    const craftFilter: any = {};
    if (crafts.length) craftFilter.craft = { in: crafts };
    if (forHire !== undefined) craftFilter.forHire = forHire;

    const [users, bands, venues, shows, scenes, listings] = await Promise.all([
      includeUsers
        ? prisma.user.findMany({
            where: {
              deletedAt: null,
              OR: [{ name: contains }, { username: contains }],
              ...locationWhere,
              ...(sceneId ? { sceneId } : {}),
              ...(Object.keys(craftFilter).length ? { crafts: { some: craftFilter } } : {}),
            },
            // select, never include: include on a User returns the password hash.
            select: userSelect,
            take: fetch,
          })
        : [],

      includeBands
        ? prisma.band.findMany({
            where: {
              deletedAt: null,
              name: contains,
              ...locationWhere,
              ...(sceneId ? { sceneId } : {}),
              ...(genreIds ? { genres: { some: { genreId: { in: genreIds } } } } : {}),
            },
            select: bandSelect,
            take: fetch,
          })
        : [],

      includeVenues
        ? prisma.venue.findMany({
            where: {
              deletedAt: null,
              name: contains,
              ...locationWhere,
              ...(sceneId ? { sceneId } : {}),
            },
            select: venueSelect,
            take: fetch,
          })
        : [],

      includeShows
        ? prisma.show.findMany({
            where: {
              ...visibleShow(),
              ...locationWhere,
              ...(sceneId ? { sceneId } : {}),
              ...(genreIds
                ? { bands: { some: { band: { genres: { some: { genreId: { in: genreIds } } } } } } }
                : {}),
              OR: [
                { venueName: contains },
                { venue: { name: contains } },
                { bands: { some: { band: { name: contains } } } },
              ],
            },
            select: showSelect,
            orderBy: { date: 'asc' },
            take: fetch,
          })
        : [],

      includeScenes
        ? prisma.scene.findMany({
            where: {
              deletedAt: null,
              OR: [{ name: contains }, { city: contains }],
              ...(state ? { state: { in: stateSpellings(state), mode: 'insensitive' } } : {}),
            },
            select: sceneSelect,
            take: fetch,
          })
        : [],

      includeListings
        ? prisma.listing.findMany({
            where: {
              ...visibleListing,
              OR: [{ title: contains }, { description: contains }],
              ...locationWhere,
            },
            select: listingSelect,
            orderBy: { createdAt: 'desc' },
            take: fetch,
          })
        : [],
    ]);

    const sameCity = (c?: string | null) => !!city && c?.toLowerCase() === city.toLowerCase();
    const sameState = (s?: string | null) => !!state && s?.toLowerCase() === state.toLowerCase();
    const heuristic: Scorer = (name, c, s, hasImage = false) =>
      score(name, q, sameCity(c), sameState(s), hasImage);

    const results: Result[] = [
      ...users.map(u => toResult.user(u as Rows['user'], heuristic)),
      ...bands.map(b => toResult.band(b as Rows['band'], heuristic)),
      ...venues.map(v => toResult.venue(v as Rows['venue'], heuristic)),
      ...shows.map(s => toResult.show(s as Rows['show'], heuristic)),
      ...scenes.map(s => toResult.scene(s as Rows['scene'], heuristic)),
      ...listings.map(l => toResult.listing(l as Rows['listing'], heuristic)),
    ];

    results.sort(
      (a, b) =>
        b.score - a.score ||
        TYPE_PRIORITY[a.type.toLowerCase() as SearchType] -
          TYPE_PRIORITY[b.type.toLowerCase() as SearchType] ||
        a.name.localeCompare(b.name),
    );

    const start = (page - 1) * limit;
    const window = results.slice(start, start + limit);

    res.json({
      results: window,
      counts: {
        user: users.length,
        band: bands.length,
        venue: venues.length,
        show: shows.length,
        scene: scenes.length,
        listing: listings.length,
      },
      page,
      limit,
      hasMore: results.length > start + limit,
      ranker: 'legacy' as Ranker,
    });
  } catch (error: any) {
    fail(res, error, 'search');
  }
};
