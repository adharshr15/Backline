import { View, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { PostCarousel, carouselSlides } from '@/components/media/post-carousel';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useTabHref } from '@/hooks/use-tab-href';
import { usePostLike } from '@/hooks/use-post-like';
import { BASE_URL } from '@/services/api';
import { Post, OwnerType, getPostOwner } from '@/services/post.service';
import type { PostFeedReason } from '@/services/feed.service';
import {
    FeedHeader, FeedContextLine, DEFAULT_POSTER, feedStyles, timeAgo, shortDate,
} from './feed-parts';

/**
 * A post in the Home feed, laid out like the post detail screen: owner, the
 * show it was posted to (tappable), full-width media, like/comment, caption.
 * Videos show a frame and open the detail screen rather than autoplaying.
 */
export function FeedPostCard({ post, reason, viewer }: {
    post: Post;
    reason: PostFeedReason;
    viewer?: { type: OwnerType; id: string };
}) {
    const router = useRouter();
    const tabHref = useTabHref();
    const { width } = useWindowDimensions();
    const textColor = useThemeColor({}, 'text');
    const iconColor = useThemeColor({}, 'icon');

    const owner = getPostOwner(post);
    const { liked, likeCount, toggleLike } = usePostLike(
        post.id,
        { liked: !!post.likedByViewer, count: post._count?.likes ?? 0 },
        viewer,
    );
    const commentCount = post._count?.comments ?? 0;

    const openPost = () => router.push({ pathname: tabHref('post'), params: { id: post.id } });
    const openShow = () => {
        if (post.show) router.push({ pathname: tabHref('show'), params: { id: post.show.id } });
    };

    return (
        <View style={feedStyles.card}>
            {reason.type === 'SHOW_MEDIA' && (
                <FeedContextLine icon="musical-notes-outline" text="From a show you follow" />
            )}
            {reason.type === 'SUB_SCENE' && (
                <FeedContextLine
                    icon="location-outline"
                    text={`${reason.scene.name} ${reason.genre.name}`}
                />
            )}
            <FeedHeader profile={owner} time={timeAgo(post.createdAt)} />

            {post.show ? (
                <TouchableOpacity
                    style={[styles.showLink, { borderColor: iconColor + '33' }]}
                    onPress={openShow}
                    activeOpacity={0.7}
                >
                    <Image
                        source={post.show.posterUrl ? { uri: `${BASE_URL}${post.show.posterUrl}` } : DEFAULT_POSTER}
                        style={styles.showThumb}
                        contentFit="cover"
                    />
                    <View style={{ flex: 1 }}>
                        <ThemedText style={styles.showLabel}>FROM THE SHOW</ThemedText>
                        <ThemedText style={styles.showTitle} numberOfLines={1}>
                            {post.show.venueName ?? `${post.show.city}, ${post.show.state}`}
                        </ThemedText>
                        <ThemedText style={styles.showSub}>{shortDate(post.show.date)}</ThemedText>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={iconColor} />
                </TouchableOpacity>
            ) : null}

            <PostCarousel slides={carouselSlides(post)} width={width} onPress={openPost} />

            <View style={feedStyles.actions}>
                <TouchableOpacity onPress={toggleLike} disabled={!viewer} hitSlop={8} style={feedStyles.action}>
                    <Ionicons name={liked ? 'heart' : 'heart-outline'} size={26} color={liked ? '#E0245E' : textColor} />
                </TouchableOpacity>
                <TouchableOpacity onPress={openPost} hitSlop={8} style={feedStyles.action}>
                    <Ionicons name="chatbubble-outline" size={23} color={textColor} />
                </TouchableOpacity>
            </View>

            {likeCount > 0 && (
                <ThemedText style={feedStyles.count}>
                    {likeCount} {likeCount === 1 ? 'like' : 'likes'}
                </ThemedText>
            )}

            {post.caption ? (
                <ThemedText style={feedStyles.caption} numberOfLines={3}>
                    <ThemedText style={feedStyles.captionName}>{owner?.name ?? ''} </ThemedText>
                    {post.caption}
                </ThemedText>
            ) : null}

            {commentCount > 0 && (
                <TouchableOpacity onPress={openPost}>
                    <ThemedText style={feedStyles.more}>
                        {commentCount === 1 ? 'View 1 comment' : `View all ${commentCount} comments`}
                    </ThemedText>
                </TouchableOpacity>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    showLink: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        marginHorizontal: 14,
        marginBottom: 10,
        padding: 8,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: 12,
    },
    showThumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: '#1e1e1e' },
    showLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 1, opacity: 0.4 },
    showTitle: { fontSize: 14, fontWeight: '600', marginTop: 1 },
    showSub: { fontSize: 12, opacity: 0.5, marginTop: 1 },
});
