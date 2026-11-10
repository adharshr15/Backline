import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { fail } from "../middlewares/error.middleware";
import { AuthRequest } from "../middlewares/auth.middleware";
import { InviteStatus, ShowStatus } from "../../generated/prisma/client";
import { NotificationType, ParticipantType } from "../../generated/prisma/enums";
import { canActAs, canActAsLower } from "../lib/authorization";
import { notifyShow, retract } from "../lib/notifications";
import { resolveSceneId } from "../lib/scenes";
import { clampLimit, parsePage } from "../lib/query";
import { showInclude, withRepostLists } from "../lib/showInclude";
import { isProfileType, readFollowGraph, showSourceWhere } from "../lib/homeFeed";


/** Returns a valid Date, or null for a missing/unparseable value. */
const parseDate = (value: unknown): Date | null => {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const d = new Date(value as string);
  return Number.isNaN(d.getTime()) ? null : d;
};

// Helper: Check if user manages show
export const canManageShow = async (showId: string, userId: string) => {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    include: {
      venue: { include: { representatives: true } },
      createdByBand: { include: { members: true } },
      createdByVenue: { include: { representatives: true } },
    }
  });

  if (!show) return false;

  // Created directly by this user
  if (show.createdByUserId === userId) return true;

  // Member of the band that created the show
  if (show.createdByBand?.members.some(m => m.userId === userId)) return true;

  // Rep of the venue that created the show
  if (show.createdByVenue?.representatives.some(r => r.userId === userId)) return true;

  // Rep of the venue attached to the show
  if (show.venue?.representatives.some(r => r.userId === userId)) return true;

  return false;
};



// READ

export const getShows = async (req: Request, res: Response) => {
  try {
    const { bandId, venueId, userId, past, city, state, dateRange } = req.query as Record<string, string | undefined>;
    const now = new Date();

    const where: any = {
      deletedAt: null,
      date: past === 'true' ? { lt: now } : { gte: now },
    };

    if (city)  where.city  = { equals: city,  mode: 'insensitive' };
    if (state) where.state = { equals: state, mode: 'insensitive' };

    if (dateRange && dateRange !== 'all' && past !== 'true') {
      const end = dateRange === 'today' ? new Date(new Date().setHours(23, 59, 59, 999))
                : dateRange === 'week'  ? new Date(Date.now() + 7 * 86400000)
                :                         new Date(Date.now() + 30 * 86400000);
      where.date = { gte: now, lte: end };
    }

    if (bandId) {
      where.OR = [
        { createdByBandId: bandId },
        { bands: { some: { bandId } } },
        { reposts: { some: { reposterType: ParticipantType.BAND, reposterId: bandId } } },
      ];
    } else if (venueId) {
      where.OR = [
        { venueId },
        { createdByVenueId: venueId },
        { reposts: { some: { reposterType: ParticipantType.VENUE, reposterId: venueId } } },
      ];
    } else if (userId) {
      where.OR = [
        { createdByUserId: userId },
        { reposts: { some: { reposterType: ParticipantType.USER, reposterId: userId } } },
      ];
    }

    const shows = await prisma.show.findMany({
      where,
      include: showInclude,
      orderBy: { date: past === 'true' ? 'desc' : 'asc' },
    });

    res.json(shows.map(withRepostLists));
  } catch (error: any) {
    fail(res, error, "show");
  }
};

export const getShowById = async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;

    const show = await prisma.show.findFirst({
      where: { id, deletedAt: null },
      include: showInclude
    });

    if (!show) return res.status(404).json({ error: "Show not found" });

    res.json(withRepostLists(show));
  } catch (error: any) {
    fail(res, error, "show");
  }
};

export const getMyShowInvites = async (req: AuthRequest, res: Response) => {
  try {

    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const invites = await prisma.showInvite.findMany({
      where: {
        band: {
          members: {
            some: { userId }
          }
        },
        status: InviteStatus.PENDING
      },
      include: {
        show: true,
        band: true
      }
    });

    res.json(invites);

  } catch (error: any) {
    fail(res, error, "show");
  }
};

// CREATE

export const createShow = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId as string;
    const { date, city, state, country, venueId, venueName, venueAddress, bandLineup, tourId, bandIds = [], doors, status, notes, ticketsUrl, creatorUserId, creatorBandId, creatorVenueId }: {
      date: string
      city: string
      state: string
      country: string
      venueId?: string
      venueName?: string
      venueAddress?: string
      bandLineup?: string
      tourId?: string
      bandIds?: string[]
      doors: string
      status: ShowStatus
      notes?: string
      ticketsUrl: string
      creatorUserId?: string
      creatorBandId?: string
      creatorVenueId?: string
    } = req.body;

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const files = req.files as Record<string, Express.Multer.File[]>;

    // Check that only one creator exists
    const creatorCount = [ creatorUserId, creatorBandId, creatorVenueId ].filter((v) => v !== undefined && v !== null).length;
    if (creatorCount != 1) {
      // 402 is Payment Required; this is a malformed request.
      return res.status(400).json({ error: "There can only be one creator of a show" });
    }

    if (!city || !state || !country) {
      return res.status(400).json({ error: "city, state and country are required" });
    }

    // `date` and `doors` are both required non-null DateTimes in the schema. Parsing
    // them here turns a missing or malformed value into a 400 instead of a Prisma 500.
    const showDate = parseDate(date);
    if (!showDate) return res.status(400).json({ error: "A valid date is required" });

    const doorsDate = parseDate(doors);
    if (!doorsDate) return res.status(400).json({ error: "A valid doors time is required" });

    if (status && !Object.values(ShowStatus).includes(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }

    // Check that user is creator user (only when creatorUserId is specified)
    if (creatorUserId && creatorUserId !== userId) {
      return res.status(403).json({ error: "You must be the creator user" });
    }

    // Check that user is in the creator band
    if (creatorBandId) {
      const membership = await prisma.bandMember.findFirst({ where: { bandId: creatorBandId, userId } });
      if (!membership) return res.status(403).json({ error: "You must be a member of the creator band" });
    }

    // Check that user is in creator venue
    if (creatorVenueId) {
      const representative = await prisma.venueRepresentative.findFirst({where: { venueId: creatorVenueId, userId}});
      if (!representative) return res.status(403).json({ error: "You must be a representative of the creator venue"});
    }

    const posterImageUrl = files?.posterImage?.[0]
      ? `/uploads/${files.posterImage[0].filename}`
      : undefined

    // From the show's own city/state, not the venue's -- venueId is nullable, and
    // deriving through the venue would drop every DIY/house show from discovery.
    const sceneId = await resolveSceneId({ city, state, country });

    const show = await prisma.$transaction(async (tx) => {
      // Create show with creator band
      const newShow = await tx.show.create({
        data: {
          date: showDate,
          city,
          state,
          country,
          sceneId,
          tourId,
          doors: doorsDate,
          posterUrl: posterImageUrl,
          ticketsUrl,
          status,
          notes,
          venueName: venueId ? undefined : venueName,
          venueAddress: venueId ? undefined : venueAddress,
          bandLineup: bandLineup || undefined,
          createdByBandId: creatorBandId,
          createdByUserId: creatorUserId,
          createdByVenueId: creatorVenueId
        }
      });

      if (bandIds.length) {
        const uniqueBandIds = [...new Set(bandIds as string[])];

        if (creatorBandId) {
          // Creator band is added directly; others get invites
          await tx.showBand.create({ data: { bandId: creatorBandId, showId: newShow.id } });
          const bandsToInvite = uniqueBandIds.filter(id => id !== creatorBandId);
          if (bandsToInvite.length) {
            await tx.showInvite.createMany({
              data: bandsToInvite.map((bandId: string) => ({ bandId, showId: newShow.id, status: "PENDING" }))
            });
          }
        } else {
          // User/venue creator — all bands get invites
          await tx.showInvite.createMany({
            data: uniqueBandIds.map((bandId: string) => ({ bandId, showId: newShow.id, status: "PENDING" }))
          });
        }
      }

      if (venueId) {
        await tx.showInvite.create({
          data: { venueId, showId: newShow.id, status: "PENDING" }
        });
      }

      return newShow;

    });

    const fullShow = await prisma.show.findUnique({
      where: { id: show.id },
      include: {
        venue: true,
        tour: true,
        bands: { include: { band: true } },
        showInvites: { include: { band: true } }
      }
    });

    res.status(201).json(fullShow);

  } catch (error: any) {
    fail(res, error, "show");
  }
};


// UPDATE

export const updateShow = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    const userId = req.user?.userId as string;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const allowed = await canManageShow(id, userId);
    if (!allowed) return res.status(403).json({ error: "Forbidden" });

    const { date, city, state, country, venueId, venueName, venueAddress, bandLineup, tourId, addBandIds, removeBandIds: removeBandIdsRaw, doors, status, notes, ticketsUrl } = req.body;

    const files = req.files as Record<string, Express.Multer.File[]>;
    const posterUrl = files?.posterImage?.[0] ? `/uploads/${files.posterImage[0].filename}` : undefined;

    // Reject malformed dates/status up front rather than letting Prisma 500.
    const nextDate = date !== undefined ? parseDate(date) : undefined;
    if (date !== undefined && !nextDate) {
      return res.status(400).json({ error: "A valid date is required" });
    }

    const nextDoors = doors !== undefined ? parseDate(doors) : undefined;
    if (doors !== undefined && !nextDoors) {
      return res.status(400).json({ error: "A valid doors time is required" });
    }

    if (status !== undefined && !Object.values(ShowStatus).includes(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }

    // Keep sceneId tracking the show's current city/state. Resolved against the
    // merged location, and outside the transaction since it may create a Scene.
    let nextSceneId: string | null | undefined;
    if (city || state || country) {
      const existing = await prisma.show.findUnique({
        where: { id },
        select: { city: true, state: true, country: true },
      });
      nextSceneId = await resolveSceneId({
        city: city ?? existing?.city,
        state: state ?? existing?.state,
        country: country ?? existing?.country,
      });
    }

    const updatedShow = await prisma.$transaction(async (tx) => {
      // --- Venue: decide what to update ---
      let venueUpdate: Record<string, any> = {};

      const currentShow = await tx.show.findUnique({ where: { id }, select: { venueId: true } });

      if (venueId) {
        if (currentShow?.venueId !== venueId) {
          if (currentShow?.venueId) {
            await tx.showInvite.deleteMany({ where: { showId: id, venueId: currentShow.venueId } });
          }
          const existingPending = await tx.showInvite.findFirst({ where: { showId: id, venueId, status: "PENDING" } });
          if (!existingPending) {
            await tx.showInvite.create({ data: { showId: id, venueId, status: "PENDING" } });
          }
        }
      } else if (venueName !== undefined) {
        if (currentShow?.venueId) {
          await tx.showInvite.deleteMany({ where: { showId: id, venueId: currentShow.venueId } });
        }
        venueUpdate = { venueName: venueName || null, venueAddress: venueAddress ?? null, venueId: null };
      }

      // --- Main show update ---
      await tx.show.update({
        where: { id },
        data: {
          date: nextDate ?? undefined,
          doors: nextDoors ?? undefined,
          city, state, country, tourId, status, notes, ticketsUrl,
          ...(nextSceneId !== undefined ? { sceneId: nextSceneId } : {}),
          ...venueUpdate,
          ...(bandLineup !== undefined ? { bandLineup: bandLineup || null } : {}),
          ...(posterUrl && { posterUrl }),
        }
      });

      // --- Band invite additions ---
      const bandsToAdd: string[] = addBandIds
        ? (Array.isArray(addBandIds) ? addBandIds : [addBandIds])
        : [];
      for (const bid of bandsToAdd) {
        const [existingInvite, existingMember] = await Promise.all([
          tx.showInvite.findFirst({ where: { showId: id, bandId: bid, status: "PENDING" } }),
          tx.showBand.findUnique({ where: { bandId_showId: { bandId: bid, showId: id } } }),
        ]);
        if (!existingInvite && !existingMember) {
          await tx.showInvite.create({ data: { showId: id, bandId: bid, status: "PENDING" } });
        }
      }

      // --- Band removals (creator removing a band from the show) ---
      const bandsToRemove: string[] = removeBandIdsRaw
        ? (Array.isArray(removeBandIdsRaw) ? removeBandIdsRaw : [removeBandIdsRaw])
        : [];
      for (const bid of bandsToRemove) {
        await tx.showBand.deleteMany({ where: { bandId: bid, showId: id } });
        // Delete ALL invites for this band+show (any status) so re-inviting later is clean
        await tx.showInvite.deleteMany({ where: { showId: id, bandId: bid } });
      }

      return tx.show.findUnique({
        where: { id },
        include: {
          venue: true,
          tour: true,
          bands: { include: { band: true } },
          showInvites: { include: { band: true } },
          createdByBand: { include: { members: true } }
        }
      });
    });

    res.json(updatedShow);

  } catch (error: any) {
    if (error.code === "P2025") return res.status(404).json({ error: "Show not found" });
    fail(res, error, "show");
  }
};


// LEAVE SHOW (self-removal by a band or venue that didn't create the show)

export const leaveShow = async (req: AuthRequest, res: Response) => {
  try {
    const showId = req.params.id as string;
    const userId = req.user?.userId as string;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { bandId, venueId } = req.body as { bandId?: string; venueId?: string };

    if (bandId) {
      const membership = await prisma.bandMember.findFirst({ where: { userId, bandId } });
      if (!membership) return res.status(403).json({ error: "Not a band member" });
      await prisma.$transaction(async (tx) => {
        await tx.showBand.deleteMany({ where: { bandId, showId } });
        await tx.showInvite.deleteMany({ where: { showId, bandId } });
      });
    } else if (venueId) {
      const rep = await prisma.venueRepresentative.findFirst({ where: { userId, venueId } });
      if (!rep) return res.status(403).json({ error: "Not a venue representative" });
      await prisma.$transaction(async (tx) => {
        await tx.showInvite.deleteMany({ where: { showId, venueId } });
        await tx.show.update({ where: { id: showId }, data: { venueId: null } });
      });
    } else {
      return res.status(400).json({ error: "bandId or venueId required" });
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error(error);
    fail(res, error, "show");
  }
};

// DELETE

export const deleteShow = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    const userId = req.user?.userId;

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const allowed = await canManageShow(id, userId);
    if (!allowed) return res.status(403).json({ error: "Forbidden" });

    await prisma.show.update({
      where: { id },
      data: { deletedAt: new Date() }
    });

    res.json({ message: "Show deleted" });

  } catch (error: any) {
    if (error.code === "P2025")
      return res.status(404).json({ error: "Show not found" });

    fail(res, error, "show");
  }
};


// REPOST

type RepostBody = {
  reposterType?: 'user' | 'band' | 'venue';
  reposterBandId?: string;
  reposterVenueId?: string;
};

/**
 * The ShowRepost key a request reposts as, after the acting-as check. Shared by
 * repost and unrepost so the inverse can never skip the check again.
 */
const resolveReposter = async (
  userId: string,
  { reposterType, reposterBandId, reposterVenueId }: RepostBody = {},
): Promise<{ reposterType: ParticipantType; reposterId: string } | { status: number; error: string }> => {
  if (reposterType === 'band') {
    if (!reposterBandId) return { status: 400, error: "reposterBandId required" };
    if (!(await canActAs(userId, ParticipantType.BAND, reposterBandId))) {
      return { status: 403, error: "Not a member of this band" };
    }
    return { reposterType: ParticipantType.BAND, reposterId: reposterBandId };
  }
  if (reposterType === 'venue') {
    if (!reposterVenueId) return { status: 400, error: "reposterVenueId required" };
    if (!(await canActAs(userId, ParticipantType.VENUE, reposterVenueId))) {
      return { status: 403, error: "Not a representative of this venue" };
    }
    return { reposterType: ParticipantType.VENUE, reposterId: reposterVenueId };
  }
  return { reposterType: ParticipantType.USER, reposterId: userId };
};

export const repostShow = async (req: AuthRequest, res: Response) => {
  try {
    const showId = req.params.id as string;
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const show = await prisma.show.findFirst({ where: { id: showId, deletedAt: null } });
    if (!show) return res.status(404).json({ error: "Show not found" });

    const reposter = await resolveReposter(userId, req.body);
    if ('error' in reposter) return res.status(reposter.status).json({ error: reposter.error });

    try {
      // Stamped by the app server, not the database, so it compares cleanly
      // against the Home feed's asOf.
      await prisma.showRepost.create({ data: { showId, ...reposter, createdAt: new Date() } });
    } catch (error: any) {
      if (error.code === "P2002") return res.status(409).json({ error: "Already reposted" });
      throw error;
    }

    await notifyShow(NotificationType.SHOW_REPOST, { type: reposter.reposterType, id: reposter.reposterId }, showId);

    res.json({ message: "Reposted" });
  } catch (error: any) {
    fail(res, error, "show");
  }
};

export const unrepostShow = async (req: AuthRequest, res: Response) => {
  try {
    const showId = req.params.id as string;
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    // `repostShow` checks the acting-as; this path must too, or anyone can
    // remove any band's repost.
    const reposter = await resolveReposter(userId, req.body);
    if ('error' in reposter) return res.status(reposter.status).json({ error: reposter.error });

    const show = await prisma.show.findUnique({ where: { id: showId }, select: { id: true } });
    if (!show) return res.status(404).json({ error: "Show not found" });

    await prisma.showRepost.deleteMany({ where: { showId, ...reposter } });
    await retract(NotificationType.SHOW_REPOST, {
      actor: { type: reposter.reposterType, id: reposter.reposterId },
      showId,
    });

    res.json({ message: "Unreposted" });
  } catch (error: any) {
    fail(res, error, "show");
  }
};


// FEED

/**
 * GET /shows/feed?followerType=&followerId=&page=&limit=
 *
 * Authenticated. The feed is a profile's personalized view, built from who it
 * follows -- reading it discloses that profile's entire follow graph, so the
 * caller must be able to act as the profile.
 */
export const getFeedShows = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { followerType, followerId } = req.query as Record<string, string>;
    if (!followerType || !followerId) {
      return res.status(400).json({ error: "followerType and followerId are required" });
    }

    if (!isProfileType(followerType)) return res.status(400).json({ error: "Invalid followerType" });

    if (!(await canActAsLower(userId, followerType, followerId))) {
      return res.status(403).json({ error: "You cannot read this profile's feed" });
    }

    const page = parsePage(req.query.page);
    const limit = clampLimit(req.query.limit, 30);

    // A fixed number of clauses (at most nine), however many profiles are
    // followed; scene follows match on the indexed sceneId, not city text.
    const orConditions = showSourceWhere(await readFollowGraph(followerType, followerId));
    if (orConditions.length === 0) return res.json([]);

    const shows = await prisma.show.findMany({
      where: { deletedAt: null, date: { gte: new Date() }, OR: orConditions },
      include: showInclude,
      orderBy: { date: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    });

    res.json(shows.map(withRepostLists));
  } catch (error: any) {
    fail(res, error, "show");
  }
};


// RSVP

type RsvpBody = { rsvpType: 'user' | 'band' | 'venue'; rsvpBandId?: string; rsvpVenueId?: string };

/** The profile an RSVP request acts as. Only call after the handler's own check. */
const rsvpActor = (userId: string, { rsvpType, rsvpBandId, rsvpVenueId }: RsvpBody) =>
  rsvpType === 'band'  ? { type: ParticipantType.BAND,  id: rsvpBandId! } :
  rsvpType === 'venue' ? { type: ParticipantType.VENUE, id: rsvpVenueId! } :
                         { type: ParticipantType.USER,  id: userId };

export const rsvpShow = async (req: AuthRequest, res: Response) => {
  try {
    const showId = req.params.id as string;
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { rsvpType, rsvpBandId, rsvpVenueId } = req.body as {
      rsvpType: 'user' | 'band' | 'venue';
      rsvpBandId?: string;
      rsvpVenueId?: string;
    };

    const show = await prisma.show.findFirst({ where: { id: showId, deletedAt: null } });
    if (!show) return res.status(404).json({ error: "Show not found" });

    if (rsvpType === 'band') {
      if (!rsvpBandId) return res.status(400).json({ error: "rsvpBandId required" });
      const membership = await prisma.bandMember.findFirst({ where: { bandId: rsvpBandId, userId } });
      if (!membership) return res.status(403).json({ error: "Not a member of this band" });
      const existing = await prisma.show.findFirst({ where: { id: showId, rsvpBands: { some: { id: rsvpBandId } } } });
      if (existing) return res.status(409).json({ error: "Already RSVP'd" });
      await prisma.show.update({ where: { id: showId }, data: { rsvpBands: { connect: { id: rsvpBandId } } } });
    } else if (rsvpType === 'venue') {
      if (!rsvpVenueId) return res.status(400).json({ error: "rsvpVenueId required" });
      const rep = await prisma.venueRepresentative.findFirst({ where: { venueId: rsvpVenueId, userId } });
      if (!rep) return res.status(403).json({ error: "Not a representative of this venue" });
      const existing = await prisma.show.findFirst({ where: { id: showId, rsvpVenues: { some: { id: rsvpVenueId } } } });
      if (existing) return res.status(409).json({ error: "Already RSVP'd" });
      await prisma.show.update({ where: { id: showId }, data: { rsvpVenues: { connect: { id: rsvpVenueId } } } });
    } else {
      const existing = await prisma.show.findFirst({ where: { id: showId, rsvpUsers: { some: { id: userId } } } });
      if (existing) return res.status(409).json({ error: "Already RSVP'd" });
      await prisma.show.update({ where: { id: showId }, data: { rsvpUsers: { connect: { id: userId } } } });
    }

    await notifyShow(NotificationType.SHOW_RSVP, rsvpActor(userId, req.body), showId);

    res.json({ message: "RSVP'd" });
  } catch (error: any) {
    fail(res, error, "show");
  }
};

export const unrsvpShow = async (req: AuthRequest, res: Response) => {
  try {
    const showId = req.params.id as string;
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { rsvpType, rsvpBandId, rsvpVenueId } = req.body as {
      rsvpType: 'user' | 'band' | 'venue';
      rsvpBandId?: string;
      rsvpVenueId?: string;
    };

    if (rsvpType === 'band') {
      if (!rsvpBandId) return res.status(400).json({ error: "rsvpBandId required" });
      // `rsvpShow` checks membership; this path must too.
      if (!(await canActAs(userId, ParticipantType.BAND, rsvpBandId))) {
        return res.status(403).json({ error: "Not a member of this band" });
      }
      await prisma.show.update({ where: { id: showId }, data: { rsvpBands: { disconnect: { id: rsvpBandId } } } });
    } else if (rsvpType === 'venue') {
      if (!rsvpVenueId) return res.status(400).json({ error: "rsvpVenueId required" });
      if (!(await canActAs(userId, ParticipantType.VENUE, rsvpVenueId))) {
        return res.status(403).json({ error: "Not a representative of this venue" });
      }
      await prisma.show.update({ where: { id: showId }, data: { rsvpVenues: { disconnect: { id: rsvpVenueId } } } });
    } else {
      await prisma.show.update({ where: { id: showId }, data: { rsvpUsers: { disconnect: { id: userId } } } });
    }

    await retract(NotificationType.SHOW_RSVP, { actor: rsvpActor(userId, req.body), showId });

    res.json({ message: "RSVP removed" });
  } catch (error: any) {
    if (error.code === "P2025") return res.status(404).json({ error: "Show not found" });
    fail(res, error, "show");
  }
};

export const getRsvpShows = async (req: AuthRequest, res: Response) => {
  try {
    const { profileType, profileId } = req.query as Record<string, string>;
    if (!profileType || !profileId) {
      return res.status(400).json({ error: "profileType and profileId are required" });
    }

    const where: any =
      profileType === 'band'  ? { rsvpBands:  { some: { id: profileId } }, deletedAt: null } :
      profileType === 'venue' ? { rsvpVenues: { some: { id: profileId } }, deletedAt: null } :
                                { rsvpUsers:  { some: { id: profileId } }, deletedAt: null };

    const shows = await prisma.show.findMany({
      where,
      include: showInclude,
      orderBy: { date: 'asc' },
    });

    res.json(shows.map(withRepostLists));
  } catch (error: any) {
    fail(res, error, "show");
  }
};


// MEDIA


