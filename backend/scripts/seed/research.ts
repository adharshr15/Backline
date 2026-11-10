// Pure builder for the research-scale corpus behind the CSCE 670 ranking project
// (~2k users, 5k bands, 500 venues, 10k shows, 3k listings across 10 cities).
//
// Unlike plan.ts (a small hand-curated dev seed), everything here is generated:
// names from word lists, genres from GENRE_SEED, popularity from a Zipf law. Each
// user also gets a hidden *taste profile*; a noisy, popularity-biased behavior model
// turns those profiles into a timestamped interaction log (follows, RSVPs, reposts,
// likes, comments, listing saves). The database state is derived from that log, and
// the log + taste profiles are exported for training and held-out evaluation.
//
// No database access. scripts/seed-research.ts writes the rows;
// tests/unit/research-plan.unit.test.ts checks the invariants.
import { GENRE_SEED } from "../../src/lib/genres.seed";
import { makeRng } from "./plan";
import type { CraftName } from "./fixtures";
import {
  RESEARCH_CITIES, FIRST_NAMES, LAST_NAMES, NAME_ADJECTIVES, NAME_NOUNS, VENUE_KINDS, DIY_KINDS, STREETS,
  BIO_HOOKS, VENUE_BIO_HOOKS, ROLE_BIOS, SHOW_NOTE_TEMPLATES, CAPTION_TEMPLATES, COMMENT_TEXTS,
  GEAR, CONDITIONS, LISTING_DESCRIPTIONS, type ResearchCity,
} from "./research-fixtures";

export const RESEARCH_PREFIX = "rs_";
export const RESEARCH_SEED = 20261109;
export const RESEARCH_TARGETS = { users: 2000, bands: 5000, venues: 500, shows: 10000, listings: 3000 } as const;
/** The interaction log spans this many days before `now`; upcoming shows run this far ahead. */
export const HISTORY_DAYS = 180;
export const FUTURE_DAYS = 90;

export type ResearchOptions = {
  seed?: number;
  /** Multiplies every target count (tests use 0.1). */
  scale?: number;
  /** 0 = popularity ignored; 1 = default long-tail pull; 2 = steep rich-get-richer. */
  popularityBias?: number;
  /** Std-dev of the Gaussian noise added to every choice score. */
  noise?: number;
  /** Probability that a choice is made inside the user's home city. */
  localBias?: number;
};
export const RESEARCH_DEFAULTS: Required<ResearchOptions> = {
  seed: RESEARCH_SEED, scale: 1, popularityBias: 1, noise: 0.6, localBias: 0.85,
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type ProfileType = "USER" | "BAND" | "VENUE";
export type Ref = { type: ProfileType; id: string };
export type Role = "fan" | "musician" | "photographer" | "scene" | "worker";
export type GenreWeight = { slug: string; weight: number };

export type ResearchUser = {
  id: string; username: string; name: string; email: string; bio: string; city: string; role: Role;
  crafts: { craft: CraftName; forHire: boolean; headline: string | null }[];
};
export type ResearchBand = { id: string; name: string; bio: string; city: string; genres: string[]; popularity: number };
export type ResearchVenue = {
  id: string; name: string; bio: string; city: string; address: string; capacity: number;
  latitude: number; longitude: number; popularity: number;
};
export type ResearchMember = { userId: string; bandId: string; role: "MANAGER" | "MEMBER" };
export type ResearchRep = { userId: string; venueId: string; role: "MANAGER" | "REPRESENTATIVE" };
export type ResearchShow = {
  id: string; city: string; date: Date; doors: Date; status: "CONFIRMED" | "PENDING" | "CANCELLED";
  venueId: string | null; venueName: string | null; venueAddress: string | null; notes: string;
  /** Band ids, headliner first. */
  lineup: string[];
  createdBy: Ref; createdAt: Date;
};
export type ResearchPost = {
  id: string; owner: Ref; uploaderUserId: string; caption: string; showId: string | null; city: string; createdAt: Date;
};
export type ResearchListing = {
  id: string; title: string; description: string; category: string; kind: "RENT" | "SALE"; price: number | null;
  openToTrades: boolean; status: "ACTIVE" | "CLAIMED" | "CLOSED"; city: string; latitude: number; longitude: number;
  owner: Ref; createdAt: Date;
};
export type Action = "FOLLOW" | "SCENE_FOLLOW" | "RSVP" | "REPOST" | "LIKE" | "COMMENT" | "SAVE";
export type TargetType = ProfileType | "SHOW" | "POST" | "LISTING" | "SCENE";
/** One interaction. A SCENE target's id is the city key. */
export type ResearchEvent = { t: Date; actor: Ref; action: Action; target: { type: TargetType; id: string }; text?: string };
/** Hidden ground truth: never shown to a ranker. */
export type TasteProfile = {
  userId: string; role: Role; homeCity: string; genres: GenreWeight[]; gear: string[]; activity: number; travel: number;
};

export type ResearchPlan = {
  users: ResearchUser[]; bands: ResearchBand[]; venues: ResearchVenue[];
  bandMembers: ResearchMember[]; venueReps: ResearchRep[];
  shows: ResearchShow[]; posts: ResearchPost[]; listings: ResearchListing[];
  events: ResearchEvent[]; tasteProfiles: TasteProfile[];
};

// ---------------------------------------------------------------------------
// Genre taxonomy helpers
// ---------------------------------------------------------------------------

const parentOf = new Map(GENRE_SEED.map(g => [g.slug, g.parent]));
const genreName = new Map(GENRE_SEED.map(g => [g.slug, g.name]));
const rootOf = (slug: string) => {
  let s = slug;
  for (let p = parentOf.get(s); p; p = parentOf.get(s)) s = p;
  return s;
};
const ROOTS = GENRE_SEED.filter(g => !g.parent).map(g => g.slug);
const descendants = new Map<string, string[]>(ROOTS.map(r => [r, GENRE_SEED.filter(g => g.parent && rootOf(g.slug) === r).map(g => g.slug)]));
/** Rough share of local bands per root genre before each city's random tilt. */
const ROOT_PREVALENCE: Record<string, number> = {
  rock: 3, punk: 2.5, metal: 2, "hip-hop": 2, electronic: 1.5, pop: 1.2, folk: 1.2, country: 1.1,
  latin: 1.3, "soul-rnb": 1, jazz: 0.8, blues: 0.6, experimental: 0.8,
};
const POSITION_WEIGHT = [1, 0.6, 0.4];
/** How strongly hidden taste drives band follows and RSVPs, relative to popTerm and noise. */
const TASTE_WEIGHT = 4;

/**
 * How well an item's genres (ordered, primary first) match a taste. 1 = the
 * taste's favourite genre is the item's only genre; a sibling under the same
 * root earns half credit; unrelated roots earn nothing.
 */
export function genreSimilarity(taste: GenreWeight[], itemGenres: readonly string[]): number {
  if (!taste.length || !itemGenres.length) return 0;
  const top = Math.max(...taste.map(t => t.weight));
  let num = 0;
  let den = 0;
  itemGenres.forEach((g, i) => {
    const pw = POSITION_WEIGHT[i] ?? 0.3;
    den += pw;
    const root = rootOf(g);
    let best = 0;
    for (const t of taste) {
      const match = t.slug === g ? 1 : rootOf(t.slug) === root ? 0.5 : 0;
      best = Math.max(best, match * (t.weight / top));
    }
    num += pw * best;
  });
  return num / den;
}

const asTaste = (slugs: readonly string[]): GenreWeight[] => slugs.map((slug, i) => ({ slug, weight: POSITION_WEIGHT[i] ?? 0.3 }));

/** The most common genres in a list, as an ordered slug list (for venues, posts). */
const topGenres = (slugs: string[], k = 3) => {
  const counts = new Map<string, number>();
  for (const s of slugs) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, k).map(([s]) => s);
};

const fill = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

export function buildResearchPlan(now: Date, options: ResearchOptions = {}): ResearchPlan {
  const opt = { ...RESEARCH_DEFAULTS, ...options };
  const rng = makeRng(opt.seed);
  const nowMs = now.getTime();
  const windowStart = nowMs - HISTORY_DAYS * DAY;
  const between = (lo: number, hi: number) => lo + rng.next() * (hi - lo);

  const gauss = () => {
    const u = Math.max(rng.next(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.next());
  };

  /** Draw a single index proportional to weight. */
  const pickWeighted = (weights: readonly number[]) => {
    let total = 0;
    for (const w of weights) total += w;
    let r = rng.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return weights.length - 1;
  };

  /**
   * k distinct indices, each draw proportional to exp(score). Cumulative table +
   * binary search with rejection: fast when k << n, which is always the case here.
   */
  const sampleByScore = (scores: readonly number[], k: number): number[] => {
    const n = scores.length;
    if (!n || k <= 0) return [];
    const max = Math.max(...scores);
    const cum = new Float64Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) {
      total += Math.exp(scores[i] - max);
      cum[i] = total;
    }
    const want = Math.min(k, n);
    const picked = new Set<number>();
    for (let tries = 0; picked.size < want && tries < want * 30; tries++) {
      const r = rng.next() * total;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      picked.add(lo);
    }
    return [...picked];
  };

  /** Split `total` across cities by weight (largest remainder), at least 1 each. */
  const allocate = (total: number) => {
    const sum = RESEARCH_CITIES.reduce((s, c) => s + c.weight, 0);
    const raw = RESEARCH_CITIES.map(c => (total * c.weight) / sum);
    const out = raw.map(x => Math.max(1, Math.floor(x)));
    let left = total - out.reduce((s, x) => s + x, 0);
    const order = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let j = 0; left > 0; j = (j + 1) % order.length, left--) out[order[j][1]]++;
    for (let j = out.length - 1; left < 0; j = (j - 1 + out.length) % out.length) {
      if (out[j] > 1) { out[j]--; left++; }
    }
    return new Map(RESEARCH_CITIES.map((c, i) => [c.key, out[i]]));
  };
  const count = (target: number) => Math.max(RESEARCH_CITIES.length, Math.round(target * opt.scale));

  /** Zipf popularity, shuffled across entities, normalized to mean 1. */
  const zipf = (n: number, s = 0.9) => {
    const raw = rng.shuffle(Array.from({ length: n }, (_, r) => 1 / Math.pow(r + 1, s)));
    const mean = raw.reduce((a, b) => a + b, 0) / n;
    return raw.map(x => x / mean);
  };
  const popTerm = (pop: number) => opt.popularityBias * 0.5 * Math.log(pop);

  const city = new Map<string, ResearchCity>(RESEARCH_CITIES.map(c => [c.key, c]));
  const otherCity = (key: string) => rng.pick(RESEARCH_CITIES.filter(c => c.key !== key)).key;
  const jitter = (c: ResearchCity) => ({
    latitude: round5(c.lat + (rng.next() - 0.5) * 0.12),
    longitude: round5(c.lng + (rng.next() - 0.5) * 0.12),
  });

  // Each city leans toward some roots more than others.
  const cityRootWeights = new Map(RESEARCH_CITIES.map(c => [
    c.key, ROOTS.map(r => (ROOT_PREVALENCE[r] ?? 0.5) * Math.exp(0.5 * gauss())),
  ]));
  const drawRoot = (cityKey: string) => ROOTS[pickWeighted(cityRootWeights.get(cityKey)!)];
  const drawUnder = (root: string) => {
    const kids = descendants.get(root)!;
    return !kids.length || rng.chance(0.15) ? root : rng.pick(kids);
  };

  // -------------------------------------------------------------------------
  // Users + hidden taste profiles
  // -------------------------------------------------------------------------

  const users: ResearchUser[] = [];
  const tasteProfiles: TasteProfile[] = [];
  const usernames = new Set<string>();
  const ROLES: Role[] = ["fan", "musician", "photographer", "scene", "worker"];
  const ROLE_SHARE = [0.52, 0.28, 0.06, 0.07, 0.07];
  const WORKER_CRAFTS: CraftName[] = [
    "SOUND_ENGINEER", "LIGHTING_TECH", "TOUR_MANAGER", "STAGE_MANAGER", "DESIGNER", "MERCH", "JOURNALIST", "DJ", "LUTHIER", "INSTRUCTOR",
  ];
  const craftLabel = (c: CraftName) => c.toLowerCase().replace(/_/g, " ");

  const crafts = (role: Role, cityName: string): ResearchUser["crafts"] => {
    const list: CraftName[] =
      role === "photographer" ? ["PHOTOGRAPHER", ...(rng.chance(0.3) ? ["VIDEOGRAPHER" as const] : [])]
      : role === "scene" ? rng.shuffle(["PROMOTER", "BOOKER", "DJ"] as CraftName[]).slice(0, rng.int(1, 2))
      : role === "worker" ? [rng.pick(WORKER_CRAFTS)]
      : role === "musician" && rng.chance(0.15) ? [rng.pick(["INSTRUCTOR", "LUTHIER", "SOUND_ENGINEER"] as CraftName[])]
      : [];
    return list.map(craft => ({
      craft,
      forHire: rng.chance(0.65),
      headline: rng.chance(0.6) ? `${craftLabel(craft)[0].toUpperCase()}${craftLabel(craft).slice(1)} in ${cityName}` : null,
    }));
  };

  const drawTaste = (cityKey: string): GenreWeight[] => {
    const nRoots = rng.chance(0.4) ? 1 : rng.chance(0.75) ? 2 : 3;
    const weights = new Map<string, number>();
    const roots = new Set<string>();
    for (let i = 0; i < nRoots * 3 && roots.size < nRoots; i++) roots.add(drawRoot(cityKey));
    for (const root of roots) {
      const rootWeight = 0.2 + rng.next();
      const nSlugs = rng.int(1, 3);
      for (let j = 0; j < nSlugs; j++) {
        const s = drawUnder(root);
        weights.set(s, (weights.get(s) ?? 0) + rootWeight / nSlugs);
      }
    }
    const total = [...weights.values()].reduce((a, b) => a + b, 0);
    return [...weights.entries()]
      .map(([slug, w]) => ({ slug, weight: Math.round((w / total) * 1e4) / 1e4 }))
      .sort((a, b) => b.weight - a.weight || a.slug.localeCompare(b.slug));
  };

  for (const [cityKey, n] of allocate(count(RESEARCH_TARGETS.users))) {
    const c = city.get(cityKey)!;
    for (let i = 0; i < n; i++) {
      // Every city needs at least one musician (band manager) and one scene person (venue manager).
      const role = i === 0 ? "musician" : i === 1 ? "scene" : ROLES[pickWeighted(ROLE_SHARE)];
      const first = rng.pick(FIRST_NAMES);
      const last = rng.pick(LAST_NAMES);
      let username = slugify(`${first}${last}`);
      for (let k = 2; usernames.has(username); k++) username = slugify(`${first}${last}`) + k;
      usernames.add(username);
      const id = `${RESEARCH_PREFIX}u_${users.length + 1}`;
      const genres = drawTaste(cityKey);
      const likes = rng.chance(0.5) ? ` Into ${genreName.get(genres[0].slug)!.toLowerCase()}.` : "";
      users.push({
        id, username, name: `${first} ${last}`, email: `${username}@research.backline.test`,
        bio: `${rng.pick(ROLE_BIOS[role])}${likes} ${c.name}, ${c.state}.`,
        city: cityKey, role, crafts: crafts(role, c.name),
      });
      const gearCats = GEAR.map(g => g.category);
      tasteProfiles.push({
        userId: id, role, homeCity: cityKey, genres,
        gear: role === "musician" ? rng.shuffle(gearCats).slice(0, rng.int(2, 3)) : rng.chance(0.3) ? [rng.pick(gearCats)] : [],
        activity: Math.round(Math.min(6, Math.max(0.15, Math.exp(0.8 * gauss()))) * 1000) / 1000,
        travel: Math.round((1 - opt.localBias) * between(0.5, 1.5) * 1000) / 1000,
      });
    }
  }
  const tasteOf = new Map(tasteProfiles.map(t => [t.userId, t]));
  const usersIn = (cityKey: string) => users.filter(u => u.city === cityKey);
  const userPop = new Map(zipf(users.length).map((p, i) =>
    [users[i].id, p * (users[i].role === "photographer" || users[i].role === "scene" ? 2 : 1)] as const));

  // -------------------------------------------------------------------------
  // Bands (+ members)
  // -------------------------------------------------------------------------

  const bandNames = new Set<string>();
  const uniqueName = (taken: Set<string>, make: () => string) => {
    for (let i = 0; i < 60; i++) {
      const n = make();
      if (!taken.has(n.toLowerCase())) { taken.add(n.toLowerCase()); return n; }
    }
    const n = make();
    for (let k = 2; ; k++) {
      const candidate = `${n} ${k}`;
      if (!taken.has(candidate.toLowerCase())) { taken.add(candidate.toLowerCase()); return candidate; }
    }
  };
  const bandName = () => {
    const a = rng.pick(NAME_ADJECTIVES);
    const n = rng.pick(NAME_NOUNS);
    const n2 = rng.pick(NAME_NOUNS);
    switch (rng.int(0, 5)) {
      case 0: return `${a} ${n}`;
      case 1: return `The ${a} ${n}`;
      case 2: return n === n2 ? `${a} ${n}` : `${n} ${n2}`;
      case 3: return `${a}${n.toLowerCase()}`;
      case 4: return n === n2 ? `The ${n}` : `${n} of ${n2}`;
      default: return `${rng.pick(FIRST_NAMES)} and the ${n}`;
    }
  };

  const bands: ResearchBand[] = [];
  const bandMembers: ResearchMember[] = [];
  const bandPops = zipf(count(RESEARCH_TARGETS.bands));
  for (const [cityKey, n] of allocate(count(RESEARCH_TARGETS.bands))) {
    const c = city.get(cityKey)!;
    const musicians = usersIn(cityKey).filter(u => u.role === "musician");
    for (let i = 0; i < n; i++) {
      const root = drawRoot(cityKey);
      const genres = [drawUnder(root)];
      const nGenres = rng.chance(0.35) ? 1 : rng.chance(0.7) ? 2 : 3;
      for (let tries = 0; genres.length < nGenres && tries < 10; tries++) {
        const g = rng.chance(0.7) ? drawUnder(root) : drawUnder(drawRoot(cityKey));
        if (!genres.includes(g)) genres.push(g);
      }
      const id = `${RESEARCH_PREFIX}b_${bands.length + 1}`;
      const name = uniqueName(bandNames, bandName);
      const genreText = genres.map(g => genreName.get(g)!.toLowerCase()).join("/");
      bands.push({
        id, name, city: cityKey, genres, popularity: Math.round(bandPops[bands.length] * 1e4) / 1e4,
        bio: `${name} is a ${genreText} band from ${c.name}, ${c.state}. ${rng.pick(BIO_HOOKS)}`,
      });
      // Musicians manage bands that match their own taste.
      const fit = musicians.map(m => 3 * genreSimilarity(tasteOf.get(m.id)!.genres, genres));
      const [managerIdx, ...memberIdx] = sampleByScore(fit, 1 + rng.int(0, 2));
      bandMembers.push({ userId: musicians[managerIdx].id, bandId: id, role: "MANAGER" });
      for (const j of memberIdx) bandMembers.push({ userId: musicians[j].id, bandId: id, role: "MEMBER" });
    }
  }
  const bandById = new Map(bands.map(b => [b.id, b]));
  const bandsIn = new Map(RESEARCH_CITIES.map(c => [c.key, bands.filter(b => b.city === c.key)]));
  const managerOf = new Map(bandMembers.filter(m => m.role === "MANAGER").map(m => [m.bandId, m.userId]));

  // -------------------------------------------------------------------------
  // Venues (+ reps)
  // -------------------------------------------------------------------------

  const venueNames = new Set<string>();
  const venueName = () => {
    const kind = rng.pick(VENUE_KINDS);
    switch (rng.int(0, 2)) {
      case 0: return `${rng.pick(NAME_NOUNS)} ${kind}`;
      case 1: return `The ${rng.pick(NAME_ADJECTIVES)} ${kind}`;
      default: return `${rng.pick(LAST_NAMES)}'s ${kind}`;
    }
  };
  const venues: ResearchVenue[] = [];
  const venueReps: ResearchRep[] = [];
  const venuePops = zipf(count(RESEARCH_TARGETS.venues), 0.8);
  for (const [cityKey, n] of allocate(count(RESEARCH_TARGETS.venues))) {
    const c = city.get(cityKey)!;
    const local = usersIn(cityKey);
    const managers = local.filter(u => u.role === "scene");
    const staff = local.filter(u => u.role === "worker" || u.role === "scene");
    for (let i = 0; i < n; i++) {
      const id = `${RESEARCH_PREFIX}v_${venues.length + 1}`;
      const name = uniqueName(venueNames, venueName);
      const capacity = Math.round(Math.min(3000, Math.max(30, Math.exp(5 + 0.9 * gauss()))) / 10) * 10;
      venues.push({
        id, name, city: cityKey, capacity, ...jitter(c),
        address: `${rng.int(100, 9999)} ${rng.pick(STREETS)}, ${c.name}, ${c.state}`,
        bio: `${capacity}-capacity room in ${c.name}. ${rng.pick(VENUE_BIO_HOOKS)}`,
        popularity: Math.round(venuePops[venues.length] * 1e4) / 1e4,
      });
      const manager = managers[i % managers.length];
      venueReps.push({ userId: manager.id, venueId: id, role: "MANAGER" });
      const rep = rng.chance(0.4) ? rng.pick(staff) : null;
      if (rep && rep.id !== manager.id) venueReps.push({ userId: rep.id, venueId: id, role: "REPRESENTATIVE" });
    }
  }
  const venueById = new Map(venues.map(v => [v.id, v]));
  const venuesIn = new Map(RESEARCH_CITIES.map(c => [c.key, venues.filter(v => v.city === c.key)]));

  // -------------------------------------------------------------------------
  // Shows -- 60% past, 40% upcoming, Fri/Sat-heavy, lineups that hang together
  // -------------------------------------------------------------------------

  const shows: ResearchShow[] = [];
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const bandTaste = new Map(bands.map(b => [b.id, asTaste(b.genres)]));
  for (const [cityKey, n] of allocate(count(RESEARCH_TARGETS.shows))) {
    const c = city.get(cityKey)!;
    const localBands = bandsIn.get(cityKey)!;
    const localVenues = venuesIn.get(cityKey)!;
    const scene = usersIn(cityKey).filter(u => u.role === "scene");
    const headlinerScores = localBands.map(b => 0.7 * Math.log(b.popularity));
    const venueScores = localVenues.map(v => 0.5 * Math.log(v.popularity));
    for (let i = 0; i < n; i++) {
      const past = rng.chance(0.6);
      let day = past ? todayUtc - rng.int(2, HISTORY_DAYS) * DAY : todayUtc + rng.int(1, FUTURE_DAYS) * DAY;
      if (rng.chance(0.6)) {
        const target = rng.chance(0.5) ? 5 : 6;
        const shifted = day + ((target - new Date(day).getUTCDay() + 7) % 7) * DAY;
        if (past ? shifted < todayUtc - DAY : shifted <= todayUtc + FUTURE_DAYS * DAY) day = shifted;
      }
      // Doors ~7-8pm Central (00:00-01:00 UTC the next day).
      const doors = new Date(day + DAY + rng.pick([0, 0, 1]) * HOUR + rng.pick([0, 30]) * MINUTE);
      const date = new Date(doors.getTime() + rng.pick([30, 45, 60]) * MINUTE);

      const headliner = localBands[sampleByScore(headlinerScores, 1)[0]];
      const supportScores = localBands.map(b =>
        b.id === headliner.id ? -50 : 0.5 * Math.log(b.popularity) + 3 * genreSimilarity(bandTaste.get(headliner.id)!, b.genres));
      const nSupport = [0, 1, 1, 2, 2, 3][rng.int(0, 5)];
      const lineup = [headliner.id, ...sampleByScore(supportScores, nSupport).map(j => localBands[j].id)];
      if (rng.chance(0.15)) {
        const touring = rng.pick(bandsIn.get(otherCity(cityKey))!);
        if (!lineup.includes(touring.id)) lineup.push(touring.id);
      }

      const venue = rng.chance(0.85) ? localVenues[sampleByScore(venueScores, 1)[0]] : null;
      const diyName = venue ? null : rng.chance(0.5)
        ? `${rng.pick(LAST_NAMES)}'s ${rng.pick(DIY_KINDS)}` : `The ${rng.pick(NAME_NOUNS)} ${rng.pick(DIY_KINDS)}`;

      const status: ResearchShow["status"] = past
        ? (rng.chance(0.03) ? "CANCELLED" : "CONFIRMED")
        : rng.chance(0.04) ? "CANCELLED" : rng.chance(0.08) ? "PENDING" : "CONFIRMED";
      const creatorRoll = rng.next();
      const createdBy: Ref =
        creatorRoll < 0.35 && venue ? { type: "VENUE", id: venue.id }
        : creatorRoll > 0.85 && scene.length ? { type: "USER", id: rng.pick(scene).id }
        : { type: "BAND", id: headliner.id };
      const createdAt = new Date(Math.min(date.getTime() - rng.int(5, 60) * DAY, nowMs - rng.int(1, 72) * HOUR));

      shows.push({
        id: `${RESEARCH_PREFIX}s_${shows.length + 1}`, city: cityKey, date, doors, status,
        venueId: venue?.id ?? null, venueName: diyName,
        venueAddress: venue ? null : `${rng.int(100, 9999)} ${rng.pick(STREETS)}, ${c.name}, ${c.state}`,
        notes: fill(rng.pick(SHOW_NOTE_TEMPLATES), {
          genre: genreName.get(headliner.genres[0])!.toLowerCase(), headliner: headliner.name,
          venue: venue?.name ?? diyName!, city: c.name,
        }),
        lineup, createdBy, createdAt,
      });
    }
  }
  const showGenres = new Map(shows.map(s => [s.id, topGenres(s.lineup.flatMap(b => bandById.get(b)!.genres))]));
  const showsOfBand = new Map<string, ResearchShow[]>();
  for (const s of shows) for (const b of s.lineup) showsOfBand.set(b, [...(showsOfBand.get(b) ?? []), s]);
  const venueGenres = new Map(venues.map(v => [v.id, [] as string[]]));
  for (const s of shows) if (s.venueId) venueGenres.get(s.venueId)!.push(...showGenres.get(s.id)!);
  for (const [id, gs] of venueGenres) venueGenres.set(id, topGenres(gs));

  // -------------------------------------------------------------------------
  // Posts
  // -------------------------------------------------------------------------

  const posts: ResearchPost[] = [];
  const pastShowsIn = new Map(RESEARCH_CITIES.map(c => [c.key, shows.filter(s => s.city === c.key && s.date.getTime() < nowMs - HOUR)]));
  const addPost = (owner: Ref, uploaderUserId: string, cityKey: string, genre: string | null, show: ResearchShow | null) => {
    const createdAt = show
      ? Math.min(nowMs - MINUTE, show.date.getTime() + rng.int(1, 72) * HOUR)
      : nowMs - between(0.02, HISTORY_DAYS) * DAY;
    posts.push({
      id: `${RESEARCH_PREFIX}p_${posts.length + 1}`, owner, uploaderUserId, city: cityKey, showId: show?.id ?? null,
      caption: fill(rng.pick(CAPTION_TEMPLATES), { city: city.get(cityKey)!.name, genre: genre ? genreName.get(genre)!.toLowerCase() : "new" }),
      createdAt: new Date(Math.round(createdAt)),
    });
  };
  for (const b of bands) {
    const n = rng.int(0, 2) + (b.popularity > 1.5 ? rng.int(1, 3) : 0);
    const played = (showsOfBand.get(b.id) ?? []).filter(s => s.date.getTime() < nowMs - HOUR);
    for (let i = 0; i < n; i++) {
      const show = played.length && rng.chance(0.35) ? rng.pick(played) : null;
      addPost({ type: "BAND", id: b.id }, managerOf.get(b.id)!, b.city, b.genres[0], show);
    }
  }
  for (const v of venues) {
    const manager = venueReps.find(r => r.venueId === v.id && r.role === "MANAGER")!.userId;
    for (let i = rng.int(1, 5); i > 0; i--) addPost({ type: "VENUE", id: v.id }, manager, v.city, venueGenres.get(v.id)![0] ?? null, null);
  }
  for (const u of users) {
    const n = u.role === "photographer" ? rng.int(3, 10) : u.role === "scene" ? rng.int(1, 4)
      : u.role === "musician" ? rng.int(0, 2) : rng.chance(0.3) ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const pastLocal = pastShowsIn.get(u.city)!;
      const show = u.role === "photographer" && pastLocal.length && rng.chance(0.5) ? rng.pick(pastLocal) : null;
      addPost({ type: "USER", id: u.id }, u.id, u.city, show ? showGenres.get(show.id)![0] : tasteOf.get(u.id)!.genres[0].slug, show);
    }
  }
  const ownerGenres = (r: Ref): string[] =>
    r.type === "BAND" ? bandById.get(r.id)!.genres
    : r.type === "VENUE" ? venueGenres.get(r.id)!
    : tasteOf.get(r.id)!.genres.slice(0, 2).map(g => g.slug);
  const postGenres = new Map(posts.map(p => [p.id, p.showId ? showGenres.get(p.showId)! : ownerGenres(p.owner)]));
  const ownerPop = (r: Ref) =>
    r.type === "BAND" ? bandById.get(r.id)!.popularity : r.type === "VENUE" ? venueById.get(r.id)!.popularity : userPop.get(r.id)!;

  // -------------------------------------------------------------------------
  // Marketplace listings
  // -------------------------------------------------------------------------

  const listings: ResearchListing[] = [];
  for (const [cityKey, n] of allocate(count(RESEARCH_TARGETS.listings))) {
    const c = city.get(cityKey)!;
    const local = usersIn(cityKey);
    const musicians = local.filter(u => u.role === "musician");
    const localBands = bandsIn.get(cityKey)!;
    const localVenues = venuesIn.get(cityKey)!;
    for (let i = 0; i < n; i++) {
      const roll = rng.next();
      const owner: Ref =
        roll < 0.7 && musicians.length ? { type: "USER", id: rng.pick(musicians).id }
        : roll < 0.85 ? { type: "BAND", id: rng.pick(localBands).id }
        : roll < 0.9 ? { type: "VENUE", id: rng.pick(localVenues).id }
        : { type: "USER", id: rng.pick(local).id };
      const gear = rng.pick(GEAR);
      const item = rng.pick(gear.items);
      const condition = rng.pick(CONDITIONS);
      const kind = rng.chance(0.4) ? "RENT" : "SALE";
      const [lo, hi] = kind === "RENT" ? gear.rentRate : gear.price;
      listings.push({
        id: `${RESEARCH_PREFIX}l_${listings.length + 1}`,
        title: kind === "RENT" ? `${item} for rent` : rng.chance(0.5) ? `${item} - ${condition}` : item,
        description: fill(rng.pick(LISTING_DESCRIPTIONS), { item, condition, city: c.name }),
        category: gear.category, kind,
        price: rng.chance(0.05) ? null : Math.round(between(lo, hi) / 5) * 5,
        openToTrades: rng.chance(0.25),
        status: rng.chance(0.88) ? "ACTIVE" : rng.chance(0.6) ? "CLAIMED" : "CLOSED",
        city: cityKey, ...jitter(c), owner,
        createdAt: new Date(Math.round(nowMs - between(0.05, 120) * DAY)),
      });
    }
  }
  const listingPop = new Map(listings.map(l => [l.id, Math.exp(0.7 * gauss())]));
  const listingsIn = new Map(RESEARCH_CITIES.map(c => [c.key, listings.filter(l => l.city === c.key)]));
  const postsIn = new Map(RESEARCH_CITIES.map(c => [c.key, posts.filter(p => p.city === c.key)]));
  const postsBy = new Map<string, ResearchPost[]>();
  for (const p of posts) postsBy.set(p.owner.id, [...(postsBy.get(p.owner.id) ?? []), p]);

  // -------------------------------------------------------------------------
  // Interaction log
  // -------------------------------------------------------------------------

  const raw: ResearchEvent[] = [];
  const seen = new Set<string>();
  const emit = (t: number, actor: Ref, action: Action, target: ResearchEvent["target"], text?: string) => {
    if (target.id === actor.id) return false;
    const key = `${action}|${actor.type}:${actor.id}|${target.type}:${target.id}`;
    if (action !== "COMMENT" && seen.has(key)) return false;
    seen.add(key);
    raw.push({ t: new Date(Math.round(Math.min(t, nowMs))), actor, action, target, ...(text ? { text } : {}) });
    return true;
  };
  const anytime = () => between(windowStart, nowMs);
  const noise = () => opt.noise * gauss();

  // Structural: members follow their band, reps their venue.
  for (const m of bandMembers) emit(anytime(), { type: "USER", id: m.userId }, "FOLLOW", { type: "BAND", id: m.bandId });
  for (const r of venueReps) emit(anytime(), { type: "USER", id: r.userId }, "FOLLOW", { type: "VENUE", id: r.venueId });

  const followed = new Map<string, Set<string>>();
  const follow = (actor: Ref, target: Ref) => {
    if (emit(anytime(), actor, "FOLLOW", target)) {
      if (!followed.has(actor.id)) followed.set(actor.id, new Set());
      followed.get(actor.id)!.add(target.id);
    }
  };
  /** Split k choices between home and one away city, per the user's travel propensity. */
  const splitTravel = (k: number, travel: number) => {
    let away = 0;
    for (let i = 0; i < k; i++) if (rng.chance(travel)) away++;
    return [k - away, away] as const;
  };

  for (const u of users) {
    const taste = tasteOf.get(u.id)!;
    const me: Ref = { type: "USER", id: u.id };
    const a = taste.activity;

    // Bands: taste + popularity + noise.
    const [homeBands, awayBands] = splitTravel(Math.max(1, Math.round(6 * a)), taste.travel);
    const away = otherCity(u.city);
    for (const [cityKey, k] of [[u.city, homeBands], [away, awayBands]] as const) {
      const pool = bandsIn.get(cityKey)!;
      const scores = pool.map(b => TASTE_WEIGHT * genreSimilarity(taste.genres, b.genres) + popTerm(b.popularity) + noise());
      for (const j of sampleByScore(scores, k)) follow(me, { type: "BAND", id: pool[j].id });
    }
    // Venues: what they book + popularity.
    const localVenues = venuesIn.get(u.city)!;
    const vScores = localVenues.map(v => 1.5 * genreSimilarity(taste.genres, venueGenres.get(v.id)!) + popTerm(v.popularity) + noise());
    for (const j of sampleByScore(vScores, Math.round(2.5 * a))) follow(me, { type: "VENUE", id: localVenues[j].id });
    // People: scene figures and like-minded locals.
    const localUsers = usersIn(u.city).filter(x => x.id !== u.id);
    const uScores = localUsers.map(x =>
      0.8 * genreSimilarity(taste.genres, tasteOf.get(x.id)!.genres.map(g => g.slug)) + popTerm(userPop.get(x.id)!) + noise());
    for (const j of sampleByScore(uScores, Math.round(3 * a))) follow(me, { type: "USER", id: localUsers[j].id });
    // Scenes.
    emit(anytime(), me, "SCENE_FOLLOW", { type: "SCENE", id: u.city });
    if (rng.chance(Math.min(0.9, taste.travel * 2))) emit(anytime(), me, "SCENE_FOLLOW", { type: "SCENE", id: away });
  }

  for (const b of bands) {
    const me: Ref = { type: "BAND", id: b.id };
    const taste = bandTaste.get(b.id)!;
    const local = bandsIn.get(b.city)!;
    const scores = local.map(x => (x.id === b.id ? -50 : 2 * genreSimilarity(taste, x.genres) + popTerm(x.popularity) + noise()));
    for (const j of sampleByScore(scores, rng.int(2, 5))) follow(me, { type: "BAND", id: local[j].id });
    const lv = venuesIn.get(b.city)!;
    const vs = lv.map(v => genreSimilarity(taste, venueGenres.get(v.id)!) + popTerm(v.popularity) + noise());
    for (const j of sampleByScore(vs, rng.int(1, 3))) follow(me, { type: "VENUE", id: lv[j].id });
  }
  for (const v of venues) {
    const taste = asTaste(venueGenres.get(v.id)!);
    const local = bandsIn.get(v.city)!;
    const scores = local.map(x => 2 * genreSimilarity(taste, x.genres) + popTerm(x.popularity) + noise());
    for (const j of sampleByScore(scores, rng.int(2, 6))) follow({ type: "VENUE", id: v.id }, { type: "BAND", id: local[j].id });
  }

  // RSVPs (+ user reposts), likes (+ comments), saves.
  const activeShowsIn = new Map(RESEARCH_CITIES.map(c => [c.key, shows.filter(s => s.city === c.key && s.status !== "CANCELLED")]));
  const rsvpWindow = (s: ResearchShow) => [Math.max(s.createdAt.getTime(), windowStart), Math.min(s.date.getTime(), nowMs)] as const;
  for (const u of users) {
    const taste = tasteOf.get(u.id)!;
    const me: Ref = { type: "USER", id: u.id };
    const mine = followed.get(u.id) ?? new Set<string>();
    const a = taste.activity;

    const [homeRsvps, awayRsvps] = splitTravel(Math.round(5 * a), taste.travel);
    for (const [cityKey, k] of [[u.city, homeRsvps], [otherCity(u.city), awayRsvps]] as const) {
      const pool = activeShowsIn.get(cityKey)!.filter(s => { const [lo, hi] = rsvpWindow(s); return hi > lo; });
      const scores = pool.map(s =>
        TASTE_WEIGHT * genreSimilarity(taste.genres, showGenres.get(s.id)!)
        + (s.lineup.some(b => mine.has(b)) ? 1.5 : 0)
        + popTerm(bandById.get(s.lineup[0])!.popularity) + noise());
      for (const j of sampleByScore(scores, k)) {
        const s = pool[j];
        const [lo, hi] = rsvpWindow(s);
        const t = between(lo, hi);
        emit(t, me, "RSVP", { type: "SHOW", id: s.id });
        if (rng.chance(0.12)) emit(between(t, hi), me, "REPOST", { type: "SHOW", id: s.id });
      }
    }

    const k = Math.round(10 * a);
    const fromFollowed = [...mine].flatMap(id => postsBy.get(id) ?? []);
    const kFollowed = fromFollowed.length ? Math.round(k * 0.6) : 0;
    const localPosts = postsIn.get(u.city)!.filter(p => p.owner.id !== u.id);
    const like = (p: ResearchPost) => {
      const t = Math.min(nowMs, p.createdAt.getTime() - Math.log(Math.max(rng.next(), 1e-9)) * 30 * HOUR);
      if (!emit(t, me, "LIKE", { type: "POST", id: p.id })) return;
      if (rng.chance(0.12)) emit(Math.min(nowMs, t + between(0, 6 * HOUR)), me, "COMMENT", { type: "POST", id: p.id }, rng.pick(COMMENT_TEXTS));
    };
    const fScores = fromFollowed.map(p => 0.8 * genreSimilarity(taste.genres, postGenres.get(p.id)!) + noise());
    for (const j of sampleByScore(fScores, kFollowed)) like(fromFollowed[j]);
    const lScores = localPosts.map(p => 2 * genreSimilarity(taste.genres, postGenres.get(p.id)!) + popTerm(ownerPop(p.owner)) + noise());
    for (const j of sampleByScore(lScores, k - kFollowed)) like(localPosts[j]);

    const kSaves = Math.round(a * (u.role === "musician" ? 3 : 0.8));
    const pool = listingsIn.get(u.city)!.filter(l => l.owner.id !== u.id);
    const sScores = pool.map(l => (taste.gear.includes(l.category) ? 2 : 0) + 0.3 * Math.log(listingPop.get(l.id)!) + noise());
    for (const j of sampleByScore(sScores, kSaves)) {
      const l = pool[j];
      emit(between(Math.max(l.createdAt.getTime(), windowStart), nowMs), me, "SAVE", { type: "LISTING", id: l.id });
    }
  }

  // Bands and venues repost the shows they are on.
  for (const s of shows) {
    if (s.status === "CANCELLED") continue;
    const [lo, hi] = rsvpWindow(s);
    if (hi <= lo) continue;
    for (const b of s.lineup) {
      if (!(s.createdBy.type === "BAND" && s.createdBy.id === b) && rng.chance(0.6)) {
        emit(between(lo, hi), { type: "BAND", id: b }, "REPOST", { type: "SHOW", id: s.id });
      }
    }
    if (s.venueId && s.createdBy.type !== "VENUE" && rng.chance(0.7)) {
      emit(between(lo, hi), { type: "VENUE", id: s.venueId }, "REPOST", { type: "SHOW", id: s.id });
    }
  }

  const events = raw
    .map((e, i) => [e, i] as const)
    .sort((x, y) => x[0].t.getTime() - y[0].t.getTime() || x[1] - y[1])
    .map(([e]) => e);

  return { users, bands, venues, bandMembers, venueReps, shows, posts, listings, events, tasteProfiles };
}

export type TextOverride = { id: string; name?: string; bio?: string; notes?: string; title?: string; description?: string; caption?: string };

/** Replace templated text with cached LLM text, keeping mentions of renamed profiles consistent. */
export function applyTextCache(plan: ResearchPlan, overrides: TextOverride[]) {
  const byId = new Map(overrides.map(o => [o.id, o]));
  const renamed = new Map<string, [string, string]>();
  for (const p of [...plan.users, ...plan.bands, ...plan.venues]) {
    const o = byId.get(p.id);
    if (o?.name && o.name !== p.name) renamed.set(p.id, [p.name, o.name]);
    if (o?.name) p.name = o.name;
    if (o?.bio) p.bio = o.bio;
  }
  const mention = (text: string, ids: (string | null)[]) =>
    ids.reduce<string>((t, id) => {
      const r = id ? renamed.get(id) : undefined;
      return r ? t.split(r[0]).join(r[1]) : t;
    }, text);
  for (const s of plan.shows) {
    const o = byId.get(s.id);
    s.notes = o?.notes ?? mention(s.notes, [...s.lineup, s.venueId]);
  }
  for (const l of plan.listings) {
    const o = byId.get(l.id);
    if (o?.title) l.title = o.title;
    if (o?.description) l.description = o.description;
  }
  for (const p of plan.posts) {
    const o = byId.get(p.id);
    if (o?.caption) p.caption = o.caption;
  }
}

/** Row counts per collection, for logging. */
export const researchCounts = (plan: ResearchPlan): Record<string, number> => {
  const out: Record<string, number> = Object.fromEntries(Object.entries(plan).map(([k, rows]) => [k, (rows as unknown[]).length]));
  for (const e of plan.events) out[`events.${e.action}`] = (out[`events.${e.action}`] ?? 0) + 1;
  return out;
};
