import { prisma } from "./prisma";
import { Craft, NotificationType, ParticipantType } from "../../generated/prisma/enums";
import { profileSummarySelect } from "./prismaSelects";
import { dedupeKey, distinctRecipients, NotificationTarget, ProfileRef } from "./notificationKeys";

export { postOwner } from "./notificationKeys";
export type { ProfileRef } from "./notificationKeys";

/**
 * In-app notifications, written when the event happens (fan-out on write).
 *
 * The writers are best-effort: a notification failing must never fail the like,
 * RSVP or follow that caused it, so errors are logged and swallowed. Callers run
 * them only after their own acting-as check has passed.
 */

export async function notify(
  type: NotificationType,
  actor: ProfileRef,
  recipients: (ProfileRef | null)[],
  target: NotificationTarget = {},
): Promise<void> {
  const to = distinctRecipients(actor, recipients);
  if (to.length === 0) return;

  try {
    await prisma.notification.createMany({
      data: to.map(recipient => ({
        type,
        recipientType: recipient.type,
        recipientId: recipient.id,
        actorType: actor.type,
        actorId: actor.id,
        postId: target.postId ?? null,
        showId: target.showId ?? null,
        commentId: target.commentId ?? null,
        craft: target.craft ?? null,
        dedupeKey: dedupeKey(type, recipient, actor, target),
      })),
      skipDuplicates: true,
    });
  } catch (error: any) {
    console.error("notify failed:", error?.message);
  }
}

/** Everyone a show belongs to: its creator, every lineup band, and its venue. */
async function showRecipients(showId: string): Promise<ProfileRef[]> {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    select: {
      createdByUserId: true,
      createdByBandId: true,
      createdByVenueId: true,
      venueId: true,
      bands: { select: { bandId: true } },
    },
  });
  if (!show) return [];

  const refs: ProfileRef[] = [];
  if (show.createdByUserId)  refs.push({ type: ParticipantType.USER,  id: show.createdByUserId });
  if (show.createdByBandId)  refs.push({ type: ParticipantType.BAND,  id: show.createdByBandId });
  if (show.createdByVenueId) refs.push({ type: ParticipantType.VENUE, id: show.createdByVenueId });
  for (const { bandId } of show.bands) refs.push({ type: ParticipantType.BAND, id: bandId });
  if (show.venueId) refs.push({ type: ParticipantType.VENUE, id: show.venueId });
  return refs;
}

export async function notifyShow(type: NotificationType, actor: ProfileRef, showId: string): Promise<void> {
  try {
    await notify(type, actor, await showRecipients(showId), { showId });
  } catch (error: any) {
    console.error("notify failed:", error?.message);
  }
}

/**
 * Delete what `notify` wrote when the event is undone. Scoped to an actor or a
 * comment, never neither -- an unscoped call would clear every notification of
 * that type.
 */
export async function retract(
  type: NotificationType,
  { actor, recipient, ...target }: NotificationTarget & { actor?: ProfileRef; recipient?: ProfileRef },
): Promise<void> {
  if (!actor && !target.commentId) return;

  try {
    await prisma.notification.deleteMany({
      where: {
        type,
        ...(actor && { actorType: actor.type, actorId: actor.id }),
        ...(recipient && { recipientType: recipient.type, recipientId: recipient.id }),
        ...(target.postId && { postId: target.postId }),
        ...(target.showId && { showId: target.showId }),
        ...(target.commentId && { commentId: target.commentId }),
        ...(target.craft && { craft: target.craft }),
      },
    });
  } catch (error: any) {
    console.error("retract notification failed:", error?.message);
  }
}

export const notificationRowSelect = {
  id: true,
  type: true,
  actorType: true,
  actorId: true,
  postId: true,
  showId: true,
  commentId: true,
  craft: true,
  readAt: true,
  createdAt: true,
} as const;

type NotificationRow = {
  id: string;
  type: NotificationType;
  actorType: string;
  actorId: string;
  postId: string | null;
  showId: string | null;
  commentId: string | null;
  craft: Craft | null;
  readAt: Date | null;
  createdAt: Date;
};

const idsOf = (rows: NotificationRow[], pick: (r: NotificationRow) => string | null) =>
  [...new Set(rows.map(pick).filter((id): id is string => !!id))];

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map(x => [x.id, x]));

/**
 * Attach the actor and target previews, in a fixed number of queries. Rows whose
 * actor or target has since been deleted are dropped: there is nothing to show.
 */
export async function hydrateNotifications(rows: NotificationRow[]) {
  const actorIds = (type: ParticipantType) => idsOf(rows.filter(r => r.actorType === type), r => r.actorId);
  const live = (ids: string[]) => ({ id: { in: ids }, deletedAt: null });

  const [users, bands, venues, posts, shows, comments] = await Promise.all([
    prisma.user.findMany({ where: live(actorIds(ParticipantType.USER)), select: profileSummarySelect }),
    prisma.band.findMany({ where: live(actorIds(ParticipantType.BAND)), select: profileSummarySelect }),
    prisma.venue.findMany({ where: live(actorIds(ParticipantType.VENUE)), select: profileSummarySelect }),
    prisma.post.findMany({
      where: live(idsOf(rows, r => r.postId)),
      select: { id: true, url: true, type: true },
    }),
    prisma.show.findMany({
      where: live(idsOf(rows, r => r.showId)),
      select: { id: true, date: true, city: true, venueName: true, posterUrl: true },
    }),
    prisma.postComment.findMany({
      where: live(idsOf(rows, r => r.commentId)),
      select: { id: true, text: true },
    }),
  ]);

  const actors: Record<string, Map<string, (typeof users)[number]>> = {
    [ParticipantType.USER]: byId(users),
    [ParticipantType.BAND]: byId(bands),
    [ParticipantType.VENUE]: byId(venues),
  };
  const postMap = byId(posts);
  const showMap = byId(shows);
  const commentMap = byId(comments);

  return rows.flatMap(row => {
    const actor = actors[row.actorType]?.get(row.actorId);
    const post = row.postId ? postMap.get(row.postId) : null;
    const show = row.showId ? showMap.get(row.showId) : null;
    const comment = row.commentId ? commentMap.get(row.commentId) : null;
    if (!actor || post === undefined || show === undefined || comment === undefined) return [];

    return [{
      id: row.id,
      type: row.type,
      createdAt: row.createdAt,
      readAt: row.readAt,
      craft: row.craft,
      actor,
      post,
      show,
      comment,
    }];
  });
}
