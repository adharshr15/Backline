import { useState } from 'react';
import { View, TouchableOpacity, Pressable, StyleSheet, Linking, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useTabHref } from '@/hooks/use-tab-href';
import { useShowEngagement } from '@/hooks/use-show-engagement';
import { BASE_URL } from '@/services/api';
import { Show } from '@/services/show.service';
import type { FeedProfile, FeedProfileType, ShowFeedReason } from '@/services/feed.service';
import { FeedHeader, FeedContextLine, feedStyles, timeAgo } from './feed-parts';

/** Notes longer than this get a "more" toggle instead of a hard 3-line cut. */
const LONG_NOTES = 120;

function contextFor(reason: ShowFeedReason, creator: FeedProfile | null, selfId?: string) {
    if (reason.type === 'REPOST') {
        const others = reason.othersCount
            ? ` and ${reason.othersCount} other${reason.othersCount === 1 ? '' : 's'}`
            : '';
        return { icon: 'repeat' as const, text: `Reposted by ${reason.by.name}${others}` };
    }
    if (reason.type === 'SCENE') {
        return { icon: 'location-outline' as const, text: `${reason.scene.name} scene` };
    }
    // Must stay above `reason.by` below, which this variant does not carry.
    if (reason.type === 'SUB_SCENE') {
        return {
            icon: 'location-outline' as const,
            text: `${reason.scene.name} ${reason.genre.name}`,
        };
    }
    // Followed through the lineup or venue rather than the creator: say who.
    const by = reason.by;
    if (!by || by.id === creator?.id || by.id === selfId) return null;
    return by.accountType === 'VENUE'
        ? { icon: 'business-outline' as const, text: `At ${by.name}` }
        : { icon: 'musical-notes-outline' as const, text: `${by.name} is playing` };
}

function showWhen(show: Show) {
    const date = new Date(show.date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    if (!show.doors?.includes('T')) return date;
    const doors = new Date(show.doors).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `${date} · Doors ${doors}`;
}

/**
 * A show in the Home feed, formatted as a post: the poster is the image and the
 * show's notes are the caption. Actions are RSVP, repost and tickets.
 */
export function FeedShowCard({ show, reason, creator, at, profile }: {
    show: Show;
    reason: ShowFeedReason;
    creator: FeedProfile | null;
    at: string;
    profile?: { type: FeedProfileType; id: string };
}) {
    const router = useRouter();
    const tabHref = useTabHref();
    const { width } = useWindowDimensions();
    const textColor = useThemeColor({}, 'text');
    const [expanded, setExpanded] = useState(false);
    const { rsvped, reposted, toggleRsvp, toggleRepost } = useShowEngagement(show, profile);

    const openShow = () => router.push({ pathname: tabHref('show'), params: { id: show.id } });

    const venue = show.venue?.name ?? show.venueName ?? 'TBA';
    const lineup = [show.bands.map(b => b.band.name).join(' · '), show.bandLineup].filter(Boolean).join(' · ');
    const context = contextFor(reason, creator, profile?.id);
    const notes = show.notes?.trim();

    return (
        <View style={feedStyles.card}>
            {context && <FeedContextLine icon={context.icon} text={context.text} />}
            <FeedHeader profile={creator} subtitle={`${venue} · ${show.city}, ${show.state}`} time={timeAgo(at)} />

            <Pressable onPress={openShow} style={{ width, height: width * 1.25, backgroundColor: '#000' }}>
                {show.posterUrl ? (
                    <Image source={{ uri: `${BASE_URL}${show.posterUrl}` }} style={styles.poster} contentFit="cover" />
                ) : (
                    // No poster: a type-only card so the show still reads at a glance.
                    <View style={styles.fallback}>
                        <ThemedText style={styles.fallbackDate} lightColor="#fff" darkColor="#fff">
                            {new Date(show.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()}
                        </ThemedText>
                        <ThemedText style={styles.fallbackVenue} lightColor="#fff" darkColor="#fff" numberOfLines={2}>
                            {venue}
                        </ThemedText>
                        {lineup ? (
                            <ThemedText style={styles.fallbackLineup} lightColor="#fff" darkColor="#fff" numberOfLines={3}>
                                {lineup}
                            </ThemedText>
                        ) : null}
                    </View>
                )}
            </Pressable>

            <View style={feedStyles.actions}>
                <TouchableOpacity onPress={toggleRsvp} disabled={!profile} hitSlop={8} style={feedStyles.action}>
                    <Ionicons name={rsvped ? 'checkmark-circle' : 'checkmark-circle-outline'} size={25} color={textColor} />
                    <ThemedText style={feedStyles.actionLabel}>{rsvped ? 'Going' : 'RSVP'}</ThemedText>
                </TouchableOpacity>
                <TouchableOpacity onPress={toggleRepost} disabled={!profile} hitSlop={8} style={feedStyles.action}>
                    <Ionicons name="repeat" size={25} color={reposted ? '#4A90D9' : textColor} />
                    <ThemedText style={[feedStyles.actionLabel, reposted && { color: '#4A90D9' }]}>
                        {reposted ? 'Reposted' : 'Repost'}
                    </ThemedText>
                </TouchableOpacity>
                <View style={{ flex: 1 }} />
                {show.ticketsUrl ? (
                    <TouchableOpacity onPress={() => Linking.openURL(show.ticketsUrl!)} hitSlop={8} style={feedStyles.action}>
                        <Ionicons name="ticket-outline" size={24} color={textColor} />
                        <ThemedText style={feedStyles.actionLabel}>Tickets</ThemedText>
                    </TouchableOpacity>
                ) : null}
            </View>

            <ThemedText style={styles.when}>{showWhen(show)}</ThemedText>
            {lineup ? <ThemedText style={styles.lineup} numberOfLines={2}>{lineup}</ThemedText> : null}

            {notes ? (
                <>
                    <ThemedText style={feedStyles.caption} numberOfLines={expanded ? undefined : 3}>
                        <ThemedText style={feedStyles.captionName}>{creator?.name ?? venue} </ThemedText>
                        {notes}
                    </ThemedText>
                    {!expanded && notes.length > LONG_NOTES && (
                        <TouchableOpacity onPress={() => setExpanded(true)} hitSlop={6}>
                            <ThemedText style={feedStyles.more}>more</ThemedText>
                        </TouchableOpacity>
                    )}
                </>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    poster: { width: '100%', height: '100%' },
    fallback: { flex: 1, justifyContent: 'flex-end', padding: 24, gap: 6, backgroundColor: '#1e1e1e' },
    fallbackDate: { fontSize: 14, fontWeight: '700', letterSpacing: 1.5, opacity: 0.6 },
    fallbackVenue: { fontSize: 34, lineHeight: 38, fontWeight: '800' },
    fallbackLineup: { fontSize: 16, lineHeight: 22, opacity: 0.8 },
    when: { fontSize: 14, fontWeight: '700', paddingHorizontal: 14, paddingTop: 2 },
    lineup: { fontSize: 13, opacity: 0.6, paddingHorizontal: 14, paddingTop: 2 },
});
