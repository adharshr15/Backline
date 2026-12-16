import type { Craft, NotificationType, ParticipantType } from "../../generated/prisma/enums";

/** Pure notification helpers (no database), so they unit-test in isolation. */

export type ProfileRef = { type: ParticipantType; id: string };

export type NotificationTarget = {
  postId?: string;
  showId?: string;
  commentId?: string;
  craft?: Craft;
};

/**
 * One notification per (type, recipient, actor, target), so toggling a like or a
 * follow off and on cannot stack duplicates. A comment is its own target, so
 * every comment notifies.
 */
export const dedupeKey = (
  type: NotificationType,
  recipient: ProfileRef,
  actor: ProfileRef,
  { postId, showId, commentId, craft }: NotificationTarget,
) =>
  [type, recipient.type, recipient.id, actor.type, actor.id, commentId ?? postId ?? showId ?? craft ?? ""].join(":");

/** Distinct recipients, never including the actor itself. */
export const distinctRecipients = (actor: ProfileRef, recipients: (ProfileRef | null)[]): ProfileRef[] => {
  const seen = new Set<string>([`${actor.type}:${actor.id}`]);
  return recipients.filter((r): r is ProfileRef => {
    if (!r) return false;
    const key = `${r.type}:${r.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** The profile that owns a post (exactly one owner column is set). */
export const postOwner = (post: {
  ownerUserId: string | null;
  ownerBandId: string | null;
  ownerVenueId: string | null;
}): ProfileRef | null =>
  post.ownerBandId  ? { type: "BAND",  id: post.ownerBandId } :
  post.ownerVenueId ? { type: "VENUE", id: post.ownerVenueId } :
  post.ownerUserId  ? { type: "USER",  id: post.ownerUserId } :
                      null;
