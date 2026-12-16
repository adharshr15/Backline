import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useTabHref } from '@/hooks/use-tab-href';
import { BASE_URL } from '@/services/api';
import { craftLabel } from '@/services/user.service';
import type { AppNotification } from '@/services/notification.service';
import { DEFAULT_POSTER, timeAgo, useOpenProfile } from '@/components/feed/feed-parts';

const AVATAR = require('@/assets/images/default/profileImage.png');

const atVenue = (n: AppNotification) => (n.show?.venueName ? ` at ${n.show.venueName}` : '');

/** What the actor did, after their name. Types this build doesn't know get a neutral line. */
function summary(n: AppNotification): string {
    switch (n.type) {
        case 'POST_LIKE': return 'liked your post.';
        case 'POST_COMMENT': return `commented: ${n.comment?.text ?? ''}`;
        case 'SHOW_REPOST': return `reposted your show${atVenue(n)}.`;
        case 'SHOW_RSVP': return `is going to your show${atVenue(n)}.`;
        case 'FOLLOW': return 'started following you.';
        case 'CRAFT_RECOMMENDATION': return `recommended you as a ${craftLabel(n.craft ?? '')}.`;
        default: return 'interacted with you.';
    }
}

/** One notification: actor avatar, what happened, and a thumbnail of the post or show. */
export function NotificationRow({ notification: n }: { notification: AppNotification }) {
    const router = useRouter();
    const tabHref = useTabHref();
    const openProfile = useOpenProfile();
    const textColor = useThemeColor({}, 'text');
    const iconColor = useThemeColor({}, 'icon');

    const onPress = () => {
        if (n.post) router.push({ pathname: tabHref('post'), params: { id: n.post.id } });
        else if (n.show) router.push({ pathname: tabHref('show'), params: { id: n.show.id } });
        else openProfile(n.actor);
    };

    const isVideo = n.post?.type === 'VIDEO';
    const thumb =
        n.post ? { uri: `${BASE_URL}${n.post.url}` } :
        n.show ? (n.show.posterUrl ? { uri: `${BASE_URL}${n.show.posterUrl}` } : DEFAULT_POSTER) :
        null;

    return (
        <TouchableOpacity
            onPress={onPress}
            activeOpacity={0.7}
            style={[styles.row, !n.readAt && { backgroundColor: textColor + '0D' }]}
        >
            <TouchableOpacity onPress={() => openProfile(n.actor)} activeOpacity={0.7}>
                <Image
                    source={n.actor.profileImageUrl ? { uri: `${BASE_URL}${n.actor.profileImageUrl}` } : AVATAR}
                    style={styles.avatar}
                />
            </TouchableOpacity>

            <ThemedText style={styles.text} numberOfLines={3}>
                <ThemedText style={styles.name}>{n.actor.name}</ThemedText>
                {' '}{summary(n)}
                <ThemedText style={[styles.time, { color: iconColor }]}>{'  '}{timeAgo(n.createdAt)}</ThemedText>
            </ThemedText>

            {isVideo ? (
                <View style={[styles.thumb, styles.videoThumb, { backgroundColor: iconColor + '33' }]}>
                    <Ionicons name="play" size={16} color={textColor} />
                </View>
            ) : thumb ? (
                <Image source={thumb} style={styles.thumb} contentFit="cover" />
            ) : null}
        </TouchableOpacity>
    );
}

const styles = StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
    avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#1e1e1e' },
    text: { flex: 1, fontSize: 14, lineHeight: 20 },
    name: { fontSize: 14, fontWeight: '700' },
    time: { fontSize: 12 },
    thumb: { width: 44, height: 44, borderRadius: 2, backgroundColor: '#1e1e1e' },
    videoThumb: { alignItems: 'center', justifyContent: 'center' },
});
