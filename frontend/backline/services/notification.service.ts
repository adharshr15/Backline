import api from './api';
import type { ProfilePreview } from './post.service';
import type { ParticipantType } from './conversation.service';

export type NotificationType =
    | 'POST_LIKE'
    | 'POST_COMMENT'
    | 'SHOW_REPOST'
    | 'SHOW_RSVP'
    | 'FOLLOW'
    | 'CRAFT_RECOMMENDATION';

export interface AppNotification {
    id: string;
    /** A newer server may send types this build doesn't know (mentions, tags): render a fallback. */
    type: NotificationType | (string & {});
    createdAt: string;
    readAt: string | null;
    actor: ProfilePreview;
    post: { id: string; url: string; type: 'PHOTO' | 'VIDEO' } | null;
    show: { id: string; date: string; city: string; venueName: string | null; posterUrl: string | null } | null;
    comment: { id: string; text: string } | null;
    craft: string | null;
}

export interface NotificationPage {
    items: AppNotification[];
    /** Pass back for the next page; null once exhausted. */
    nextCursor: string | null;
}

export const getNotifications = async (
    profileType: ParticipantType,
    profileId: string,
    cursor?: string | null,
): Promise<NotificationPage> => {
    const res = await api.get('/notifications', {
        params: { profileType, profileId, ...(cursor ? { cursor } : {}) },
    });
    return res.data;
};

export const getUnreadNotificationCount = async (profileType: ParticipantType, profileId: string): Promise<number> => {
    const res = await api.get('/notifications/unread-count', { params: { profileType, profileId } });
    return res.data.count;
};

/** Mark read everything up to `before` (the newest createdAt shown). */
export const markNotificationsRead = async (
    profileType: ParticipantType,
    profileId: string,
    before?: string,
): Promise<void> => {
    await api.post('/notifications/read', { profileType, profileId, ...(before ? { before } : {}) });
};
