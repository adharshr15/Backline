import api from './api';
import { Post, ProfilePreview } from './post.service';
import { Show } from './show.service';

export type FeedProfileType = 'user' | 'band' | 'venue';
export type FeedProfile = ProfilePreview;

/** Arrived through a followed sub-scene: "Austin" + "Hardcore". */
export type SubSceneFeedReason = {
    type: 'SUB_SCENE';
    scene: { id: string; name: string };
    genre: { slug: string; name: string };
};

/** Why a post is in the feed. SHOW_MEDIA: posted to a show the profile follows. */
export type PostFeedReason = { type: 'FOLLOWED' | 'SCENE' | 'SHOW_MEDIA' } | SubSceneFeedReason;

/** Why a show is in the feed. FOLLOWED.by is the creator, lineup band or venue followed. */
export type ShowFeedReason =
    | { type: 'REPOST'; by: FeedProfile; othersCount: number }
    | { type: 'FOLLOWED'; by: FeedProfile | null }
    | { type: 'SCENE'; scene: { id: string; name: string } }
    | SubSceneFeedReason;

export type FeedItem =
    | { kind: 'POST'; key: string; at: string; reason: PostFeedReason; post: Post }
    | { kind: 'SHOW'; key: string; at: string; reason: ShowFeedReason; creator: FeedProfile | null; show: Show };

export interface FeedPage {
    items: FeedItem[];
    /** Pass back for the next page; null once the feed is exhausted. */
    nextCursor: string | null;
}

/** The Home feed (GET /feed): posts and upcoming shows, newest activity first. */
export const getHomeFeed = async (
    profileType: FeedProfileType,
    profileId: string,
    cursor?: string | null,
): Promise<FeedPage> => {
    const res = await api.get('/feed', {
        params: { profileType, profileId, ...(cursor ? { cursor } : {}) },
    });
    return res.data;
};
