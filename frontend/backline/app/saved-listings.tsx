import { useState, useCallback } from 'react';
import {
  View,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useTabHref } from '@/hooks/use-tab-href';
import { useAuth } from '@/context/AuthContext';
import { Listing, SaverType, getSavedListings } from '@/services/listing.service';
import { ListingCard, useGridTileWidth } from '@/components/listing-card';

// Listings the active profile has saved, newest first
export default function SavedListingsScreen() {
  const router = useRouter();
  const tabHref = useTabHref();
  const { activeProfile } = useAuth();
  const borderColor = useThemeColor({}, 'text');
  const bg = useThemeColor({}, 'background');
  const tileWidth = useGridTileWidth(2, 16, 12);

  const [listings, setListings] = useState<Listing[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const saverType = (
    activeProfile?.accountType === 'BAND' ? 'BAND' :
    activeProfile?.accountType === 'VENUE' ? 'VENUE' : 'USER'
  ) as SaverType;

  // Reload from the top on focus so an unsave on the detail screen shows on back
  const load = useCallback(() => {
    if (!activeProfile) { setLoading(false); return; }
    getSavedListings(saverType, activeProfile.id)
      .then(page => { setListings(page.items); setNextCursor(page.nextCursor); })
      .catch(() => { setListings([]); setNextCursor(null); })
      .finally(() => setLoading(false));
  }, [activeProfile?.id, saverType]);

  useFocusEffect(load);

  const loadMore = () => {
    if (!activeProfile || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    getSavedListings(saverType, activeProfile.id, nextCursor)
      .then(page => { setListings(prev => [...prev, ...page.items]); setNextCursor(page.nextCursor); })
      .catch(() => {})
      .finally(() => setLoadingMore(false));
  };

  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = nativeEvent;
    if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 200) loadMore();
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: bg }]} edges={['top']}>
      <View style={[styles.header, { borderBottomColor: borderColor }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.closeBtn} hitSlop={8}>
          <Ionicons name="chevron-back" size={24} color={borderColor} />
        </TouchableOpacity>
        <ThemedText style={styles.headerTitle}>Saved</ThemedText>
        <View style={styles.headerSpacer} />
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: 48 }} />
      ) : listings.length === 0 ? (
        <ThemedText style={styles.empty}>No saved gear yet.</ThemedText>
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.gridScroll}
          onScroll={onScroll}
          scrollEventThrottle={200}
        >
          <View style={styles.grid}>
            {listings.map(listing => (
              <ListingCard
                key={listing.id}
                listing={listing}
                width={tileWidth}
                onPress={(l) => router.push({ pathname: tabHref('listing'), params: { id: l.id } })}
              />
            ))}
          </View>
          {loadingMore && <ActivityIndicator style={{ marginTop: 16 }} />}
        </ScrollView>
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
  empty: { textAlign: 'center', marginTop: 48, opacity: 0.5, paddingHorizontal: 16 },
  gridScroll: { paddingTop: 16, paddingBottom: 48 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    gap: 12,
  },
});
