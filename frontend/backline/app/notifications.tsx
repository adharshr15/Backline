import { useState, useCallback, useEffect, useRef } from 'react';
import { View, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useAuth } from '@/context/AuthContext';
import { ParticipantType } from '@/services/conversation.service';
import { AppNotification, getNotifications, markNotificationsRead } from '@/services/notification.service';
import { NotificationRow } from '@/components/notifications/notification-row';

// The active profile's notifications, newest first. Opening the screen marks them
// read; rows that were unread on arrival stay highlighted for this visit.
export default function NotificationsScreen() {
  const router = useRouter();
  const { activeProfile } = useAuth();
  const textColor = useThemeColor({}, 'text');
  const iconColor = useThemeColor({}, 'icon');
  const bg = useThemeColor({}, 'background');

  const [items, setItems] = useState<AppNotification[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);

  const profileType = (
    activeProfile?.accountType === 'BAND' ? 'BAND' :
    activeProfile?.accountType === 'VENUE' ? 'VENUE' : 'USER'
  ) as ParticipantType;
  const profileId = activeProfile?.id;

  const loadFirstPage = useCallback(async () => {
    if (!profileId) return;
    try {
      const page = await getNotifications(profileType, profileId);
      setItems(page.items);
      setCursor(page.nextCursor);
      // Marking read clears everything older too, so unread rows are always the
      // newest: none on the first page means none at all.
      if (page.items.some(n => !n.readAt)) {
        markNotificationsRead(profileType, profileId, page.items[0].createdAt).catch(() => {});
      }
    } catch (e) {
      console.error(e);
    }
  }, [profileId, profileType]);

  // Loads on open and on pull-to-refresh, not on every focus, so coming back
  // from a post keeps the scroll position and this visit's highlights.
  useEffect(() => {
    loadFirstPage().finally(() => setLoading(false));
  }, [loadFirstPage]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadFirstPage();
    setRefreshing(false);
  };

  const loadMore = async () => {
    if (!profileId || !cursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await getNotifications(profileType, profileId, cursor);
      setItems(prev => {
        const seen = new Set(prev.map(n => n.id));
        return [...prev, ...page.items.filter(n => !seen.has(n.id))];
      });
      setCursor(page.nextCursor);
    } catch (e) {
      console.error(e);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: bg }]} edges={['top']}>
      <View style={[styles.header, { borderBottomColor: textColor }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.closeBtn} hitSlop={8}>
          <Ionicons name="chevron-back" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={styles.headerTitle}>Notifications</ThemedText>
        <View style={styles.headerSpacer} />
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: 48 }} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={n => n.id}
          renderItem={({ item }) => <NotificationRow notification={item} />}
          ItemSeparatorComponent={() => (
            <View style={[styles.separator, { backgroundColor: iconColor + '33' }]} />
          )}
          onEndReached={loadMore}
          onEndReachedThreshold={0.6}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={textColor} />}
          ListEmptyComponent={<ThemedText style={styles.empty}>No notifications yet.</ThemedText>}
          ListFooterComponent={loadingMore ? <ActivityIndicator style={{ marginVertical: 24 }} /> : null}
          contentContainerStyle={{ paddingBottom: 32 }}
          showsVerticalScrollIndicator={false}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  closeBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 13, fontWeight: '600', letterSpacing: 0.5, opacity: 0.6, textTransform: 'uppercase' },
  headerSpacer: { width: 32 },
  separator: { height: StyleSheet.hairlineWidth },
  empty: { textAlign: 'center', marginTop: 48, opacity: 0.5, paddingHorizontal: 16 },
});
