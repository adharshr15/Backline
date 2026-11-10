import { Response } from "express";
import { fail } from "../middlewares/error.middleware";
import { AuthRequest } from "../middlewares/auth.middleware";
import { canActAsLower } from "../lib/authorization";
import { clampLimit } from "../lib/query";
import { decodeCursor, encodeCursor, ExploreCursor } from "../lib/exploreCursor";
import { buildHomeFeed, isProfileType, FEED_MAX_ITEMS } from "../lib/homeFeed";

const DEFAULT_PAGE = 10;
const MAX_PAGE = 30;

/**
 * GET /feed?profileType=user|band|venue&profileId=&cursor=&limit=
 *
 * The Home feed (lib/homeFeed.ts). Authenticated, and the caller must be able
 * to act as the profile: the feed is built from, and so discloses, its follow
 * graph.
 */
export const getHomeFeed = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { profileType, profileId } = req.query as Record<string, string | undefined>;
    if (!isProfileType(profileType) || !profileId) {
      return res.status(400).json({ error: "profileType (user, band or venue) and profileId are required" });
    }
    if (!(await canActAsLower(userId, profileType, profileId))) {
      return res.status(403).json({ error: "You cannot read this profile's feed" });
    }

    let cursor: ExploreCursor = { asOf: new Date(), offset: 0 };
    if (req.query.cursor !== undefined) {
      const decoded = decodeCursor(req.query.cursor, new Date(), FEED_MAX_ITEMS);
      if (!decoded) return res.status(400).json({ error: "Invalid cursor" });
      cursor = decoded;
    }
    const limit = clampLimit(req.query.limit, DEFAULT_PAGE, MAX_PAGE);

    const { items, nextOffset, total } = await buildHomeFeed(
      { type: profileType, id: profileId }, cursor, limit,
    );

    res.json({
      items,
      nextCursor: nextOffset < total ? encodeCursor({ asOf: cursor.asOf, offset: nextOffset }) : null,
    });
  } catch (error: any) {
    fail(res, error, "feed");
  }
};
