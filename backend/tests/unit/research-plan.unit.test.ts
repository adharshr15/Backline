import { describe, it, expect } from "vitest";
import {
  applyTextCache, buildResearchPlan, genreSimilarity, RESEARCH_PREFIX, RESEARCH_TARGETS, type ResearchPlan,
} from "../../scripts/seed/research";
import { RESEARCH_CITIES } from "../../scripts/seed/research-fixtures";
import { GENRE_SEED } from "../../src/lib/genres.seed";

const NOW = new Date("2026-11-09T18:00:00Z");
const SMALL = { scale: 0.1 };
const plan = buildResearchPlan(NOW, SMALL);

const GENRES = new Set(GENRE_SEED.map(g => g.slug));
const ids = (p: ResearchPlan) => ({
  user: new Set(p.users.map(u => u.id)),
  band: new Set(p.bands.map(b => b.id)),
  venue: new Set(p.venues.map(v => v.id)),
  show: new Set(p.shows.map(s => s.id)),
  post: new Set(p.posts.map(x => x.id)),
  listing: new Set(p.listings.map(l => l.id)),
});

describe("buildResearchPlan: identity", () => {
  it("is deterministic for the same clock and options", () => {
    expect(buildResearchPlan(NOW, SMALL)).toEqual(plan);
  });

  it("varies with the seed", () => {
    expect(buildResearchPlan(NOW, { ...SMALL, seed: 7 }).events).not.toEqual(plan.events);
  });

  it("prefixes every id", () => {
    const all = [...plan.users, ...plan.bands, ...plan.venues, ...plan.shows, ...plan.posts, ...plan.listings];
    expect(all.every(x => x.id.startsWith(RESEARCH_PREFIX))).toBe(true);
  });
});

describe("buildResearchPlan: corpus", () => {
  it("hits the target counts at full scale", () => {
    const full = buildResearchPlan(NOW);
    expect(full.users).toHaveLength(RESEARCH_TARGETS.users);
    expect(full.bands).toHaveLength(RESEARCH_TARGETS.bands);
    expect(full.venues).toHaveLength(RESEARCH_TARGETS.venues);
    expect(full.shows).toHaveLength(RESEARCH_TARGETS.shows);
    expect(full.listings).toHaveLength(RESEARCH_TARGETS.listings);
  }, 60_000);

  it("spreads profiles and shows over every city", () => {
    for (const c of RESEARCH_CITIES) {
      expect(plan.bands.some(b => b.city === c.key), c.key).toBe(true);
      expect(plan.venues.some(v => v.city === c.key), c.key).toBe(true);
      expect(plan.shows.some(s => s.city === c.key), c.key).toBe(true);
    }
  });

  it("keeps names, usernames and emails unique", () => {
    const lower = (xs: string[]) => new Set(xs.map(x => x.toLowerCase())).size;
    expect(lower(plan.bands.map(b => b.name))).toBe(plan.bands.length);
    expect(lower(plan.venues.map(v => v.name))).toBe(plan.venues.length);
    expect(lower(plan.users.map(u => u.username))).toBe(plan.users.length);
    expect(lower(plan.users.map(u => u.email))).toBe(plan.users.length);
  });

  it("gives every band 1-3 known genres and exactly one local manager", () => {
    const userCity = new Map(plan.users.map(u => [u.id, u.city]));
    for (const b of plan.bands) {
      expect(b.genres.length).toBeGreaterThanOrEqual(1);
      expect(b.genres.length).toBeLessThanOrEqual(3);
      expect(b.genres.every(g => GENRES.has(g))).toBe(true);
      const managers = plan.bandMembers.filter(m => m.bandId === b.id && m.role === "MANAGER");
      expect(managers).toHaveLength(1);
      expect(userCity.get(managers[0].userId)).toBe(b.city);
    }
  });

  it("gives every venue exactly one manager", () => {
    for (const v of plan.venues) {
      expect(plan.venueReps.filter(r => r.venueId === v.id && r.role === "MANAGER")).toHaveLength(1);
    }
  });

  it("builds shows with a local headliner, a local venue, and sane dates", () => {
    const band = new Map(plan.bands.map(b => [b.id, b]));
    const venue = new Map(plan.venues.map(v => [v.id, v]));
    for (const s of plan.shows) {
      expect(s.lineup.length).toBeGreaterThanOrEqual(1);
      expect(new Set(s.lineup).size).toBe(s.lineup.length);
      expect(band.get(s.lineup[0])!.city).toBe(s.city);
      if (s.venueId) expect(venue.get(s.venueId)!.city).toBe(s.city);
      else expect(s.venueName).toBeTruthy();
      expect(s.createdAt.getTime()).toBeLessThan(s.date.getTime());
      expect(s.createdAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
      expect(s.doors.getTime()).toBeLessThan(s.date.getTime());
    }
  });

  it("mixes past and upcoming shows", () => {
    const upcoming = plan.shows.filter(s => s.date > NOW).length / plan.shows.length;
    expect(upcoming).toBeGreaterThan(0.25);
    expect(upcoming).toBeLessThan(0.55);
  });

  it("only attaches posts to past shows the owner could have been at", () => {
    const show = new Map(plan.shows.map(s => [s.id, s]));
    for (const p of plan.posts) {
      expect(p.createdAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
      if (p.showId) expect(p.createdAt.getTime()).toBeGreaterThanOrEqual(show.get(p.showId)!.date.getTime());
    }
  });

  it("prices and categorizes listings from the gear catalog", () => {
    for (const l of plan.listings) {
      expect(l.category).toBeTruthy();
      expect(["RENT", "SALE"]).toContain(l.kind);
      if (l.price !== null) expect(l.price).toBeGreaterThan(0);
    }
  });
});

describe("buildResearchPlan: interaction log", () => {
  const known = ids(plan);
  const targetExists = (t: { type: string; id: string }) =>
    t.type === "SCENE" ? RESEARCH_CITIES.some(c => c.key === t.id) : known[t.type.toLowerCase() as keyof typeof known].has(t.id);

  it("is sorted by time and never in the future", () => {
    for (let i = 1; i < plan.events.length; i++) {
      expect(plan.events[i].t.getTime()).toBeGreaterThanOrEqual(plan.events[i - 1].t.getTime());
    }
    expect(plan.events.every(e => e.t.getTime() <= NOW.getTime())).toBe(true);
  });

  it("refers only to existing actors and targets", () => {
    for (const e of plan.events) {
      expect(known[e.actor.type.toLowerCase() as "user" | "band" | "venue"].has(e.actor.id)).toBe(true);
      expect(targetExists(e.target), JSON.stringify(e)).toBe(true);
    }
  });

  it("has every interaction kind", () => {
    const kinds = new Set(plan.events.map(e => e.action));
    for (const k of ["FOLLOW", "SCENE_FOLLOW", "RSVP", "REPOST", "LIKE", "COMMENT", "SAVE"]) expect(kinds).toContain(k);
  });

  it("never duplicates a follow, RSVP, repost, like or save", () => {
    const keys = plan.events
      .filter(e => e.action !== "COMMENT")
      .map(e => `${e.action}|${e.actor.type}:${e.actor.id}|${e.target.type}:${e.target.id}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("respects causality: RSVPs before the show, likes after the post, saves after the listing", () => {
    const show = new Map(plan.shows.map(s => [s.id, s]));
    const post = new Map(plan.posts.map(p => [p.id, p]));
    const listing = new Map(plan.listings.map(l => [l.id, l]));
    for (const e of plan.events) {
      const t = e.t.getTime();
      if (e.action === "RSVP" || e.action === "REPOST") {
        const s = show.get(e.target.id)!;
        expect(t).toBeLessThanOrEqual(s.date.getTime());
        expect(t).toBeGreaterThanOrEqual(s.createdAt.getTime());
      }
      if (e.action === "LIKE" || e.action === "COMMENT") expect(t).toBeGreaterThanOrEqual(post.get(e.target.id)!.createdAt.getTime());
      if (e.action === "SAVE") expect(t).toBeGreaterThanOrEqual(listing.get(e.target.id)!.createdAt.getTime());
    }
  });

  it("only lets users RSVP, like, comment and save", () => {
    for (const e of plan.events) {
      if (["RSVP", "LIKE", "COMMENT", "SAVE"].includes(e.action)) expect(e.actor.type).toBe("USER");
    }
  });
});

describe("buildResearchPlan: hidden taste profiles", () => {
  it("has one profile per user with known genres", () => {
    expect(plan.tasteProfiles).toHaveLength(plan.users.length);
    for (const t of plan.tasteProfiles) {
      expect(t.genres.length).toBeGreaterThan(0);
      expect(t.genres.every(g => GENRES.has(g.slug) && g.weight > 0)).toBe(true);
    }
  });

  /** Mean taste similarity of the bands users followed vs. random local bands. */
  const followAlignment = (p: ResearchPlan) => {
    const taste = new Map(p.tasteProfiles.map(t => [t.userId, t]));
    const band = new Map(p.bands.map(b => [b.id, b]));
    const follows = p.events.filter(e => e.action === "FOLLOW" && e.actor.type === "USER" && e.target.type === "BAND");
    const followed = follows.map(e => genreSimilarity(taste.get(e.actor.id)!.genres, band.get(e.target.id)!.genres));
    const baseline = follows.map((e, i) => {
      const b = p.bands[(i * 7919) % p.bands.length];
      return genreSimilarity(taste.get(e.actor.id)!.genres, b.genres);
    });
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    return mean(followed) - mean(baseline);
  };

  it("makes follows reflect the hidden taste, so it is learnable", () => {
    expect(followAlignment(plan)).toBeGreaterThan(0.1);
  });

  it("weakens that signal as noise grows", () => {
    const noisy = buildResearchPlan(NOW, { ...SMALL, noise: 3 });
    expect(followAlignment(noisy)).toBeLessThan(followAlignment(plan));
  });

  it("concentrates follows on popular bands as popularityBias grows", () => {
    const topShare = (p: ResearchPlan) => {
      const counts = new Map<string, number>();
      for (const e of p.events) if (e.action === "FOLLOW" && e.target.type === "BAND") counts.set(e.target.id, (counts.get(e.target.id) ?? 0) + 1);
      const sorted = [...counts.values()].sort((a, b) => b - a);
      const total = sorted.reduce((s, x) => s + x, 0);
      return sorted.slice(0, Math.ceil(p.bands.length * 0.05)).reduce((s, x) => s + x, 0) / total;
    };
    const flat = buildResearchPlan(NOW, { ...SMALL, popularityBias: 0 });
    const steep = buildResearchPlan(NOW, { ...SMALL, popularityBias: 2 });
    expect(topShare(steep)).toBeGreaterThan(topShare(flat));
  });
});

describe("genreSimilarity", () => {
  it("is 1 for an exact primary match and 0 for unrelated roots", () => {
    expect(genreSimilarity([{ slug: "shoegaze", weight: 1 }], ["shoegaze"])).toBeCloseTo(1);
    expect(genreSimilarity([{ slug: "shoegaze", weight: 1 }], ["bluegrass"])).toBe(0);
  });

  it("gives partial credit for a sibling under the same root", () => {
    const s = genreSimilarity([{ slug: "shoegaze", weight: 1 }], ["indie-rock"]);
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThan(1);
  });
});

describe("applyTextCache", () => {
  it("replaces text and keeps show notes consistent with renamed bands", () => {
    const p = buildResearchPlan(NOW, { scale: 0.02 });
    const show = p.shows.find(s => s.notes.includes(p.bands.find(b => b.id === s.lineup[0])!.name))!;
    const band = p.bands.find(b => b.id === show.lineup[0])!;
    const listing = p.listings[0];
    applyTextCache(p, [
      { id: band.id, name: "Zz Renamed Zz", bio: "LLM bio" },
      { id: listing.id, title: "LLM title" },
    ]);
    expect(band.name).toBe("Zz Renamed Zz");
    expect(band.bio).toBe("LLM bio");
    expect(show.notes).toContain("Zz Renamed Zz");
    expect(listing.title).toBe("LLM title");
  });
});
