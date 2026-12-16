import { useState, useCallback, useEffect, useRef } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View, FlatList, StyleSheet, ActivityIndicator, TouchableOpacity, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isConvUnread } from '@/utils/lastRead';
import { ThemedText } from '@/components/themed-text';
import { FeedPostCard } from '@/components/feed/feed-post-card';
import { FeedShowCard } from '@/components/feed/feed-show-card';
import { useAuth } from '@/context/AuthContext';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useTabHref } from '@/hooks/use-tab-href';
import { Fonts } from '@/constants/theme';
import { getHomeFeed, FeedItem, FeedPage, FeedProfileType } from '@/services/feed.service';
import RankerToggle from '@/components/dev/ranker-toggle';
import { Ranker, useRanker } from '@/hooks/use-ranker';
import { getMyConversations, getMyInvites, ParticipantType } from '@/services/conversation.service';
import { getFollowedScenes } from '@/services/scene.service';
import { getUnreadNotificationCount } from '@/services/notification.service';

const TYPE_LABEL: Record<string, string> = {
    USER: 'User',
    BAND: 'Band',
    VENUE: 'Venue',
};

export default function HomeScreen() {
    const router = useRouter();
    const tabHref = useTabHref();
    const { activeProfile } = useAuth();
    const bgColor = useThemeColor({}, 'background');
    const textColor = useThemeColor({}, 'text');
    const iconColor = useThemeColor({}, 'icon');

    const [items, setItems] = useState<FeedItem[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const loadingMoreRef = useRef(false);
    const [hasUnread, setHasUnread] = useState(false);
    const [hasUnreadNotifs, setHasUnreadNotifs] = useState(false);
    const [sceneCount, setSceneCount] = useState(0);
    const ranker = useRanker();
    const [feedRanker, setFeedRanker] = useState<Ranker | null>(null);

    const accountType = (
        activeProfile?.accountType === 'BAND'  ? 'BAND' :
        activeProfile?.accountType === 'VENUE' ? 'VENUE' : 'USER'
    ) as ParticipantType;
    const profileType = accountType.toLowerCase() as FeedProfileType;
    const profileId = activeProfile?.id;
    const profile = profileId ? { type: profileType, id: profileId } : undefined;
    const viewer = profileId ? { type: accountType, id: profileId } : undefined;

    // Switching profile starts a fresh feed. Reset during render, not in an effect:
    // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
    const feedKey = profileId ? `${profileType}:${profileId}:${ranker ?? ''}` : '';
    const [loadedFor, setLoadedFor] = useState(feedKey);
    if (loadedFor !== feedKey) {
        setLoadedFor(feedKey);
        setItems([]);
        setCursor(null);
        setLoading(true);
    }

    const fetchFirstPage = useCallback(async (): Promise<FeedPage | null> => {
        if (!profileId) return null;
        getFollowedScenes(profileId, profileType).then(s => setSceneCount(s.length)).catch(() => {});
        return getHomeFeed(profileType, profileId, null, ranker);
    }, [profileId, profileType, ranker]);

    const applyFirstPage = (page: FeedPage | null) => {
        if (!page) return;
        setItems(page.items);
        setCursor(page.nextCursor);
        setFeedRanker(page.ranker ?? null);
    };

    // The feed loads per profile and on pull-to-refresh, not on every focus, so
    // coming back from a post or show keeps the scroll position.
    useEffect(() => {
        let cancelled = false;
        fetchFirstPage()
            .then(page => { if (!cancelled) applyFirstPage(page); })
            .catch(console.error)
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [fetchFirstPage]);

    const checkUnread = useCallback(() => {
        if (!profileId) return;
        getUnreadNotificationCount(accountType, profileId)
            .then(count => setHasUnreadNotifs(count > 0))
            .catch(() => {});
        // Unread: any pending invite, or any conversation with unread messages.
        Promise.all([
            getMyInvites(accountType, profileId).catch(() => []),
            getMyConversations(accountType, profileId).catch(() => []),
        ]).then(([invites, convs]) => {
            if (invites.length > 0) { setHasUnread(true); return; }
            setHasUnread(convs.some(conv => isConvUnread(conv, accountType, profileId)));
        });
    }, [profileId, accountType]);

    useFocusEffect(checkUnread);

    const onRefresh = async () => {
        setRefreshing(true);
        try {
            applyFirstPage(await fetchFirstPage());
        } catch (e) {
            console.error(e);
        }
        setRefreshing(false);
    };

    const loadMore = async () => {
        if (!profileId || !cursor || loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
        try {
            const page = await getHomeFeed(profileType, profileId, cursor);
            setItems(prev => {
                const seen = new Set(prev.map(i => i.key));
                return [...prev, ...page.items.filter(i => !seen.has(i.key))];
            });
            setCursor(page.nextCursor);
        } catch (e) {
            console.error(e);
        } finally {
            loadingMoreRef.current = false;
            setLoadingMore(false);
        }
    };

    const renderItem = ({ item }: { item: FeedItem }) =>
        item.kind === 'POST'
            ? <FeedPostCard post={item.post} reason={item.reason} viewer={viewer} />
            : <FeedShowCard show={item.show} reason={item.reason} creator={item.creator} at={item.at} profile={profile} />;

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: bgColor }]} edges={['top']}>
            <View style={styles.headerRow}>
                <View>
                    <ThemedText style={styles.title}>Following</ThemedText>
                    <ThemedText style={styles.sub}>
                        as {activeProfile?.name} ({TYPE_LABEL[activeProfile?.accountType ?? 'USER']})
                        {sceneCount > 0 ? ` · ${sceneCount} scene${sceneCount !== 1 ? 's' : ''}` : ''}
                    </ThemedText>
                    {__DEV__ && (
                        <View style={styles.devRow}>
                            <RankerToggle answered={feedRanker} />
                        </View>
                    )}
                </View>
                <View style={styles.headerIcons}>
                    <TouchableOpacity onPress={() => router.push(tabHref('notifications'))} style={styles.dmBtn}>
                        <Ionicons name="notifications-outline" size={26} color={textColor} />
                        {hasUnreadNotifs && <View style={styles.unreadDot} />}
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => router.push(tabHref('messages'))} style={styles.dmBtn}>
                        <Ionicons name="chatbubble-ellipses-outline" size={26} color={textColor} />
                        {hasUnread && <View style={styles.unreadDot} />}
                    </TouchableOpacity>
                </View>
            </View>

            {loading && <ActivityIndicator style={{ marginTop: 32 }} />}

            <FlatList
                data={items}
                keyExtractor={item => item.key}
                renderItem={renderItem}
                ItemSeparatorComponent={() => (
                    <View style={[styles.separator, { backgroundColor: iconColor + '33' }]} />
                )}
                onEndReached={loadMore}
                onEndReachedThreshold={0.6}
                refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={textColor} />}
                ListEmptyComponent={!loading ? (
                    <View style={styles.emptyWrap}>
                        <ThemedText style={styles.empty}>
                            Follow bands, venues and scenes to fill your feed.
                        </ThemedText>
                        <TouchableOpacity
                            style={[styles.emptyBtn, { borderColor: textColor }]}
                            onPress={() => router.navigate('/explore' as any)}
                        >
                            <ThemedText style={styles.emptyBtnText}>Explore</ThemedText>
                        </TouchableOpacity>
                    </View>
                ) : null}
                ListFooterComponent={
                    loadingMore ? <ActivityIndicator style={{ marginVertical: 24 }} /> :
                    items.length > 0 && !cursor ? (
                        <ThemedText style={styles.caughtUp}>You&apos;re all caught up</ThemedText>
                    ) : null
                }
                contentContainerStyle={{ paddingBottom: 32 }}
                showsVerticalScrollIndicator={false}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        marginBottom: 0,
    },
    headerIcons: { flexDirection: 'row', gap: 10 },
    devRow: { marginTop: 6 },
    dmBtn: { paddingTop: 10, paddingLeft: 8 },
    unreadDot: {
        position: 'absolute',
        top: 8,
        right: -2,
        width: 9,
        height: 9,
        borderRadius: 5,
        backgroundColor: '#FF3B30',
    },
    title: {
        fontSize: 28,
        fontFamily: Fonts?.rounded ?? 'normal',
        fontWeight: '700',
        marginTop: 8,
    },
    sub: {
        fontSize: 13,
        opacity: 0.5,
        marginBottom: 8,
        marginTop: 2,
    },
    separator: { height: StyleSheet.hairlineWidth },
    emptyWrap: { alignItems: 'center', marginTop: 40, paddingHorizontal: 32, gap: 16 },
    empty: {
        textAlign: 'center',
        opacity: 0.4,
    },
    emptyBtn: {
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: 2,
        paddingHorizontal: 20,
        paddingVertical: 8,
    },
    emptyBtnText: { fontSize: 14, fontWeight: '600' },
    caughtUp: {
        textAlign: 'center',
        fontSize: 13,
        opacity: 0.4,
        marginVertical: 24,
    },
});
