import { ComponentProps } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useTabHref } from '@/hooks/use-tab-href';
import { BASE_URL } from '@/services/api';
import type { FeedProfile } from '@/services/feed.service';

const AVATAR = require('@/assets/images/default/profileImage.png');
export const DEFAULT_POSTER = require('@/assets/images/default/headerImage.png');

type IconName = ComponentProps<typeof Ionicons>['name'];

/** Compact age for a feed timestamp: "now", "5m", "3h", "2d", then a date. */
export function timeAgo(iso: string) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function shortDate(iso: string) {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Opens a profile screen inside the current tab's stack. */
export function useOpenProfile() {
    const router = useRouter();
    const tabHref = useTabHref();
    return (p: FeedProfile) => {
        const seg = p.accountType === 'BAND' ? 'view-band' : p.accountType === 'VENUE' ? 'view-venue' : 'view-user';
        router.push(tabHref(`${seg}/${p.id}`));
    };
}

/** The small "Reposted by X" / "From a show you follow" line above a card. */
export function FeedContextLine({ icon, text }: { icon: IconName; text: string }) {
    const iconColor = useThemeColor({}, 'icon');
    return (
        <View style={styles.context}>
            <Ionicons name={icon} size={13} color={iconColor} />
            <ThemedText style={styles.contextText} numberOfLines={1}>{text}</ThemedText>
        </View>
    );
}

/** Avatar, name and age: the top row of every feed card. */
export function FeedHeader({ profile, subtitle, time }: {
    profile: FeedProfile | null;
    subtitle?: string | null;
    time: string;
}) {
    const openProfile = useOpenProfile();
    return (
        <View style={styles.header}>
            <TouchableOpacity
                style={styles.headerMain}
                onPress={profile ? () => openProfile(profile) : undefined}
                disabled={!profile}
                activeOpacity={0.7}
            >
                <Image
                    source={profile?.profileImageUrl ? { uri: `${BASE_URL}${profile.profileImageUrl}` } : AVATAR}
                    style={styles.avatar}
                />
                <View style={styles.headerText}>
                    <ThemedText style={styles.name} numberOfLines={1}>{profile?.name ?? 'Unknown'}</ThemedText>
                    {subtitle ? <ThemedText style={styles.subtitle} numberOfLines={1}>{subtitle}</ThemedText> : null}
                </View>
            </TouchableOpacity>
            <ThemedText style={styles.time}>{time}</ThemedText>
        </View>
    );
}

export const feedStyles = StyleSheet.create({
    card: { paddingBottom: 14 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 },
    action: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    actionLabel: { fontSize: 13, fontWeight: '600' },
    count: { fontSize: 14, fontWeight: '700', paddingHorizontal: 14, paddingTop: 2 },
    caption: { fontSize: 14, lineHeight: 20, paddingHorizontal: 14, paddingTop: 4 },
    captionName: { fontWeight: '700' },
    more: { fontSize: 13, opacity: 0.5, paddingHorizontal: 14, paddingTop: 2 },
});

const styles = StyleSheet.create({
    context: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingTop: 10 },
    contextText: { fontSize: 12, fontWeight: '600', opacity: 0.55, flexShrink: 1 },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, gap: 10 },
    headerMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
    headerText: { flex: 1 },
    avatar: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#1e1e1e' },
    name: { fontSize: 14, fontWeight: '700' },
    subtitle: { fontSize: 12, opacity: 0.55 },
    time: { fontSize: 12, opacity: 0.45 },
});
