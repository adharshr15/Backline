import { Response } from "express";
import { prisma } from "../lib/prisma";
import { fail } from "../middlewares/error.middleware";
import { AuthRequest } from "../middlewares/auth.middleware";
import { canActAs, isValidParticipantType } from "../lib/authorization";
import { clampLimit } from "../lib/query";
import { hydrateNotifications, notificationRowSelect } from "../lib/notifications";

const PAGE_DEFAULT = 20;
const PAGE_MAX = 50;

/**
 * The recipient a request reads as, after the acting-as check: notifications
 * disclose who engaged with a profile, so only someone who may act as it can
 * read or clear them. Sends the error response and returns null on failure.
 */
const resolveRecipient = async (req: AuthRequest, res: Response, source: Record<string, unknown>) => {
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }

  const { profileType, profileId } = source;
  if (!isValidParticipantType(profileType) || typeof profileId !== "string" || !profileId) {
    res.status(400).json({ error: "profileType (USER, BAND or VENUE) and profileId are required" });
    return null;
  }
  if (!(await canActAs(userId, profileType, profileId))) {
    res.status(403).json({ error: "You cannot read this profile's notifications" });
    return null;
  }
  return { recipientType: profileType as string, recipientId: profileId };
};

// GET /notifications?profileType&profileId&limit&cursor — newest first.
export const getNotifications = async (req: AuthRequest, res: Response) => {
  try {
    const recipient = await resolveRecipient(req, res, req.query);
    if (!recipient) return;

    const take = clampLimit(req.query.limit, PAGE_DEFAULT, PAGE_MAX);
    const cursor = typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined;

    const rows = await prisma.notification.findMany({
      where: recipient,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: take + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: notificationRowSelect,
    });

    const page = rows.slice(0, take);
    res.json({
      items: await hydrateNotifications(page),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
    });
  } catch (error: any) {
    fail(res, error, "notifications");
  }
};

// GET /notifications/unread-count?profileType&profileId — for the bell badge.
export const getUnreadCount = async (req: AuthRequest, res: Response) => {
  try {
    const recipient = await resolveRecipient(req, res, req.query);
    if (!recipient) return;

    const count = await prisma.notification.count({ where: { ...recipient, readAt: null } });
    res.json({ count });
  } catch (error: any) {
    fail(res, error, "notifications");
  }
};

// POST /notifications/read { profileType, profileId, before? } — mark read up to
// `before` (the newest createdAt the client has seen), so a notification that
// arrives while the screen loads is not cleared unseen.
export const markNotificationsRead = async (req: AuthRequest, res: Response) => {
  try {
    const recipient = await resolveRecipient(req, res, req.body ?? {});
    if (!recipient) return;

    let before = new Date();
    if (req.body.before !== undefined) {
      const parsed = typeof req.body.before === "string" ? new Date(req.body.before) : null;
      if (!parsed || Number.isNaN(parsed.getTime())) return res.status(400).json({ error: "Invalid before" });
      before = parsed;
    }

    const { count } = await prisma.notification.updateMany({
      where: { ...recipient, readAt: null, createdAt: { lte: before } },
      data: { readAt: new Date() },
    });
    res.json({ updated: count });
  } catch (error: any) {
    fail(res, error, "notifications");
  }
};
