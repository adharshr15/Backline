import { useState, useRef, useEffect } from 'react';
import { View, FlatList, Pressable, StyleSheet, ViewToken } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import { ThemedText } from '@/components/themed-text';
import { VideoTileThumb } from '@/components/media/media-tile';
import { BASE_URL } from '@/services/api';
import { Post, MediaType, postSlides } from '@/services/post.service';

export type CarouselSlide = { key: string; uri: string; type: MediaType };

/** A saved post's slides as absolute URIs, ready for <PostCarousel>. */
export const carouselSlides = (post: Pick<Post, 'url' | 'type' | 'media'>): CarouselSlide[] =>
    postSlides(post).map((s, i) => ({ key: `${i}:${s.url}`, uri: `${BASE_URL}${s.url}`, type: s.type }));

const VIEWABILITY = { itemVisiblePercentThreshold: 60 };

/** A detail-screen video: its own player, paused once swiped away. */
function VideoSlide({ uri, active }: { uri: string; active: boolean }) {
    const player = useVideoPlayer(uri, p => { p.loop = false; });
    useEffect(() => { if (!active) player.pause(); }, [active, player]);
    return <VideoView player={player} style={styles.media} nativeControls contentFit="contain" fullscreenOptions={{ enable: true }} />;
}

/**
 * A post's media as a square, swipeable carousel. `feed` shows video frames and
 * hands taps to onPress; `detail` plays videos inline. A single slide renders
 * like the old single-media view: no dots, no counter, no swiping.
 */
export function PostCarousel({ slides, width, variant = 'feed', contentFit = 'cover', onPress }: {
    slides: CarouselSlide[];
    width: number;
    variant?: 'feed' | 'detail';
    contentFit?: 'cover' | 'contain';
    onPress?: () => void;
}) {
    const [index, setIndex] = useState(0);
    const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
        const first = viewableItems[0];
        if (first?.index != null) setIndex(first.index);
    }).current;

    const multi = slides.length > 1;
    const active = Math.min(index, slides.length - 1);

    const renderSlide = (slide: CarouselSlide, i: number) => {
        if (slide.type !== 'VIDEO') {
            return <Image source={{ uri: slide.uri }} style={styles.media} contentFit={contentFit} />;
        }
        if (variant === 'detail') return <VideoSlide uri={slide.uri} active={i === active} />;
        return (
            <>
                <VideoTileThumb uri={slide.uri} style={styles.media} />
                <View style={styles.play}>
                    <Ionicons name="play-circle" size={54} color="#fff" />
                </View>
            </>
        );
    };

    return (
        <View style={{ width, height: width, backgroundColor: '#000' }}>
            <FlatList
                data={slides}
                keyExtractor={s => s.key}
                horizontal
                pagingEnabled
                scrollEnabled={multi}
                showsHorizontalScrollIndicator={false}
                onViewableItemsChanged={onViewableItemsChanged}
                viewabilityConfig={VIEWABILITY}
                getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
                renderItem={({ item, index: i }) =>
                    onPress
                        ? <Pressable onPress={onPress} style={{ width, height: width }}>{renderSlide(item, i)}</Pressable>
                        : <View style={{ width, height: width }}>{renderSlide(item, i)}</View>
                }
            />
            {multi && (
                <>
                    <View style={styles.counter} pointerEvents="none">
                        <ThemedText style={styles.counterText}>{active + 1}/{slides.length}</ThemedText>
                    </View>
                    <View style={styles.dots} pointerEvents="none">
                        {slides.map((s, i) => (
                            <View key={s.key} style={[styles.dot, i === active && styles.dotActive]} />
                        ))}
                    </View>
                </>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    media: { width: '100%', height: '100%' },
    play: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
    counter: {
        position: 'absolute',
        top: 10,
        right: 10,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 12,
        backgroundColor: 'rgba(0,0,0,0.55)',
    },
    counterText: { color: '#fff', fontSize: 12, fontWeight: '600', lineHeight: 16 },
    dots: {
        position: 'absolute',
        bottom: 10,
        left: 0,
        right: 0,
        flexDirection: 'row',
        justifyContent: 'center',
        gap: 5,
    },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.45)' },
    dotActive: { backgroundColor: '#fff' },
});
