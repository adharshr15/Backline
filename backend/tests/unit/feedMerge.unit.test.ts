import { describe, it, expect } from "vitest";
import { mergeFeed, applyRanking, FeedEntry } from "../../src/lib/feedMerge";

const at = (minute: number) => new Date(Date.UTC(2026, 8, 12, 12, minute));
const keysOf = (entries: FeedEntry[]) => entries.map(e => e.key);
const reposterIds = (entry: FeedEntry) => (entry.kind === "SHOW" ? entry.reposters.map(r => r.id) : []);

describe("mergeFeed", () => {
  it("returns an empty feed for empty pools", () => {
    expect(mergeFeed([], [], [])).toEqual([]);
  });

  it("orders posts and shows newest first", () => {
    const out = mergeFeed([{ id: "p1", at: at(1) }, { id: "p2", at: at(3) }], [{ id: "s1", at: at(2) }], []);
    expect(keysOf(out)).toEqual(["POST:p2", "SHOW:s1", "POST:p1"]);
  });

  it("breaks timestamp ties by key so the order is stable", () => {
    const out = mergeFeed([{ id: "b", at: at(1) }, { id: "a", at: at(1) }], [{ id: "a", at: at(1) }], []);
    expect(keysOf(out)).toEqual(["POST:a", "POST:b", "SHOW:a"]);
  });

  it("places an announced show at its announcement, with no reposters", () => {
    const [show] = mergeFeed([], [{ id: "s", at: at(4) }], []);
    expect(show).toMatchObject({ kind: "SHOW", id: "s", at: at(4), reposters: [] });
  });

  it("moves a show to its latest repost and credits every reposter, newest first", () => {
    const out = mergeFeed([{ id: "p", at: at(5) }], [{ id: "s", at: at(1) }], [
      { showId: "s", reposterType: "USER", reposterId: "u1", at: at(7) },
      { showId: "s", reposterType: "BAND", reposterId: "b1", at: at(9) },
    ]);

    expect(keysOf(out)).toEqual(["SHOW:s", "POST:p"]);
    expect(out[0].at).toEqual(at(9));
    expect(reposterIds(out[0])).toEqual(["b1", "u1"]);
  });

  it("lists a show once however many ways it surfaces", () => {
    const out = mergeFeed([], [{ id: "s", at: at(1) }], [
      { showId: "s", reposterType: "USER", reposterId: "u1", at: at(2) },
      { showId: "s", reposterType: "VENUE", reposterId: "v1", at: at(3) },
    ]);
    expect(keysOf(out)).toEqual(["SHOW:s"]);
  });

  it("keeps the announcement when no repost is newer", () => {
    const [show] = mergeFeed([], [{ id: "s", at: at(5) }], [
      { showId: "s", reposterType: "USER", reposterId: "u1", at: at(5) },
    ]);
    expect(show.at).toEqual(at(5));
    expect(reposterIds(show)).toEqual([]);
  });

  it("surfaces a show seen only through a repost", () => {
    const [show] = mergeFeed([], [], [
      { showId: "s", reposterType: "BAND", reposterId: "b1", at: at(4) },
    ]);
    expect(show).toMatchObject({ kind: "SHOW", id: "s", at: at(4) });
    expect(reposterIds(show)).toEqual(["b1"]);
  });

  it("collapses a duplicated post", () => {
    const out = mergeFeed([{ id: "p", at: at(1) }, { id: "p", at: at(1) }], [], []);
    expect(keysOf(out)).toEqual(["POST:p"]);
  });
});

describe("applyRanking", () => {
  const at = new Date("2026-11-01T00:00:00Z");
  const entries: FeedEntry[] = [
    { kind: "POST", key: "POST:a", id: "a", at },
    { kind: "SHOW", key: "SHOW:b", id: "b", at, reposters: [] },
    { kind: "POST", key: "POST:c", id: "c", at },
  ];

  it("orders by the ranked keys", () => {
    expect(applyRanking(entries, ["post:c", "show:b", "post:a"]).map(e => e.key)).toEqual(["POST:c", "SHOW:b", "POST:a"]);
  });

  it("keeps unranked entries after, in merged order, and ignores unknown or repeated keys", () => {
    const out = applyRanking(entries, ["post:zzz", "post:c", "post:c", "show:a"]);
    expect(out.map(e => e.key)).toEqual(["POST:c", "POST:a", "SHOW:b"]);
  });

  it("is always a permutation of the input", () => {
    expect(applyRanking(entries, []).map(e => e.key)).toEqual(entries.map(e => e.key));
  });
});
