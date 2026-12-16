/**
 * Merges the Home feed's activity pools into one newest-first list. Pure, so
 * the ordering is unit-tested without a database.
 *
 * A show can surface several ways -- announced, and reposted by any number of
 * followed profiles -- but appears once, at its latest activity. When that
 * activity is a repost (strictly newer than the announcement), the entry
 * carries every reposter, newest first, for "Reposted by X and N others".
 */

export type FeedProfileType = "USER" | "BAND" | "VENUE";

export type Activity = { id: string; at: Date };

export type RepostActivity = {
  showId: string;
  reposterType: FeedProfileType;
  reposterId: string;
  at: Date;
};

export type Reposter = { type: FeedProfileType; id: string; at: Date };

export type FeedEntry =
  | { kind: "POST"; key: string; id: string; at: Date }
  | { kind: "SHOW"; key: string; id: string; at: Date; reposters: Reposter[] };

/** Newest first; equal timestamps fall back to a string key so paging is stable. */
const newestFirst = (a: { at: Date; key: string }, b: { at: Date; key: string }) =>
  b.at.getTime() - a.at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export const mergeFeed = (
  posts: Activity[],
  showCreations: Activity[],
  reposts: RepostActivity[],
): FeedEntry[] => {
  const entries = new Map<string, FeedEntry>();

  for (const p of posts) {
    const key = `POST:${p.id}`;
    entries.set(key, { kind: "POST", key, id: p.id, at: p.at });
  }

  const announced = new Map(showCreations.map(s => [s.id, s.at]));
  const repostsByShow = new Map<string, Reposter[]>();
  for (const r of reposts) {
    const list = repostsByShow.get(r.showId) ?? [];
    list.push({ type: r.reposterType, id: r.reposterId, at: r.at });
    repostsByShow.set(r.showId, list);
  }

  for (const id of new Set([...announced.keys(), ...repostsByShow.keys()])) {
    const createdAt = announced.get(id);
    const reposters = (repostsByShow.get(id) ?? [])
      .map(r => ({ ...r, key: `${r.type}:${r.id}` }))
      .sort(newestFirst)
      .map(({ key, ...r }) => r);

    const latestRepost = reposters[0]?.at;
    const repostWins = !!latestRepost && (!createdAt || latestRepost.getTime() > createdAt.getTime());

    const key = `SHOW:${id}`;
    entries.set(key, {
      kind: "SHOW",
      key,
      id,
      at: repostWins ? latestRepost! : createdAt!,
      reposters: repostWins ? reposters : [],
    });
  }

  return [...entries.values()].sort(newestFirst);
};

/**
 * Reorder merged entries by a ranker's keys ("post:<id>" / "show:<id>").
 * Ranked entries come first in ranked order; entries the ranker left out keep
 * their merged order after them; keys that match no entry are ignored. So the
 * result is always a permutation of `entries` -- a ranker can reorder the feed,
 * never add to it or shrink it.
 */
export const applyRanking = (entries: FeedEntry[], rankedKeys: string[]): FeedEntry[] => {
  const byKey = new Map(entries.map(e => [`${e.kind.toLowerCase()}:${e.id}`, e]));
  const out: FeedEntry[] = [];
  const placed = new Set<string>();
  for (const k of rankedKeys) {
    const e = byKey.get(k);
    if (e && !placed.has(k)) {
      placed.add(k);
      out.push(e);
    }
  }
  for (const e of entries) {
    if (!placed.has(`${e.kind.toLowerCase()}:${e.id}`)) out.push(e);
  }
  return out;
};
