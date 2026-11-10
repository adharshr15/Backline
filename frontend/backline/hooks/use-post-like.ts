import { useState } from 'react';
import { likePost, unlikePost, OwnerType } from '@/services/post.service';

/**
 * Optimistic like toggle for a post, reconciled with the server's count.
 * Re-seeds whenever a fresh copy of the post arrives with different values.
 */
export function usePostLike(
    postId: string | undefined,
    initial: { liked: boolean; count: number },
    viewer?: { type: OwnerType; id: string },
) {
    const [liked, setLiked] = useState(initial.liked);
    const [likeCount, setLikeCount] = useState(initial.count);

    // Adjusting state during render (not in an effect) on new server values:
    // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
    const seedKey = `${postId}:${initial.liked}:${initial.count}`;
    const [seededFor, setSeededFor] = useState(seedKey);
    if (seededFor !== seedKey) {
        setSeededFor(seedKey);
        setLiked(initial.liked);
        setLikeCount(initial.count);
    }

    const toggleLike = async () => {
        if (!postId || !viewer) return;
        const next = !liked;
        setLiked(next);
        setLikeCount(c => c + (next ? 1 : -1));
        try {
            const res = next
                ? await likePost(postId, viewer.type, viewer.id)
                : await unlikePost(postId, viewer.type, viewer.id);
            setLiked(res.liked);
            setLikeCount(res.likeCount);
        } catch {
            setLiked(!next);
            setLikeCount(c => c + (next ? -1 : 1));
        }
    };

    return { liked, likeCount, toggleLike };
}
