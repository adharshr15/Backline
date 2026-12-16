/**
 * Client for the learned-ranking service (ranking/backline_rank/api in this repo).
 *
 * The service is an optimisation, never a dependency: every call returns null
 * when RANKING_URL is unset, the service errors, answers slowly, or answers with
 * anything that does not validate -- and callers then use the heuristic ranking.
 *
 * It only ever returns ranked (type, id, score). Callers re-apply every
 * visibility rule and hydrate with their own selects, so a stale or wrong
 * service can reorder results but cannot leak or resurrect anything.
 */

export const RANKERS = ["learned", "legacy"] as const;
export type Ranker = (typeof RANKERS)[number];

/** Search is re-issued per keystroke: a slow ranker must not be felt. */
export const RANKING_TIMEOUT_MS = 250;
const MAX_HITS = 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type RankedHit<T extends string = string> = { type: T; id: string; score: number | null };

/** The configured base URL, or null when unset or not an http(s) URL. */
export const rankingUrl = (): string | null => {
  const raw = process.env.RANKING_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
};

/** undefined when absent, null when present but invalid. */
export const parseRanker = (value: unknown): Ranker | null | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return (RANKERS as readonly string[]).includes(v) ? (v as Ranker) : null;
};

/** What a request gets when it does not ask: learned whenever a service is configured. */
export const defaultRanker = (): Ranker => (rankingUrl() ? "learned" : "legacy");

const post = async (path: string, body: unknown): Promise<unknown> => {
  const base = rankingUrl();
  if (!base) return null;
  const controller = new AbortController();
  // Covers the body read too: the signal aborts res.json() as well as fetch().
  const timer = setTimeout(() => controller.abort(), RANKING_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const hits = <T extends string>(value: unknown, types: readonly T[]): RankedHit<T>[] | null => {
  if (!Array.isArray(value) || value.length > MAX_HITS) return null;
  const out: RankedHit<T>[] = [];
  for (const h of value) {
    if (!h || typeof h !== "object") return null;
    const { type, id, score } = h as Record<string, unknown>;
    if (typeof type !== "string" || !(types as readonly string[]).includes(type)) return null;
    if (typeof id !== "string" || !ID.test(id)) return null;
    if (score !== null && score !== undefined && (typeof score !== "number" || !Number.isFinite(score))) return null;
    out.push({ type: type as T, id, score: typeof score === "number" ? score : null });
  }
  return out;
};

export const SEARCH_RANK_TYPES = ["user", "band", "venue", "show", "listing"] as const;
export type SearchRankType = (typeof SEARCH_RANK_TYPES)[number];

export type SearchRanking = { hits: RankedHit<SearchRankType>[]; total: number; counts: Partial<Record<SearchRankType, number>> };

export const rankSearch = async (req: {
  q: string;
  viewer: { type: "user" | "band" | "venue"; id: string };
  types: SearchRankType[];
  city?: string;
  state?: string;
  limit: number;
  offset: number;
}): Promise<SearchRanking | null> => {
  const body = await post("/search", req);
  if (!body || typeof body !== "object") return null;
  const { results, total, counts } = body as Record<string, unknown>;
  const parsed = hits(results, SEARCH_RANK_TYPES);
  if (!parsed || typeof total !== "number" || !Number.isInteger(total) || total < 0) return null;
  const safeCounts: Partial<Record<SearchRankType, number>> = {};
  if (counts && typeof counts === "object") {
    for (const t of SEARCH_RANK_TYPES) {
      const n = (counts as Record<string, unknown>)[t];
      if (typeof n === "number" && Number.isInteger(n) && n >= 0) safeCounts[t] = n;
    }
  }
  return { hits: parsed, total, counts: safeCounts };
};

/**
 * The Home-feed pool reordered. `pool` keys are "post:<id>" / "show:<id>";
 * `expand: false` asks for a reordering of exactly that pool.
 */
export const rankFeed = async (
  viewer: { type: "user" | "band" | "venue"; id: string },
  pool: string[],
): Promise<RankedHit<"post" | "show">[] | null> => {
  const body = await post("/feed", { viewer, pool, expand: false });
  if (!body || typeof body !== "object") return null;
  return hits((body as Record<string, unknown>).results, ["post", "show"] as const);
};
