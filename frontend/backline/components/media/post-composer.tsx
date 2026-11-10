import { useState, useEffect } from 'react';
import {
    Modal, View, TextInput, TouchableOpacity, ActivityIndicator, ScrollView,
    StyleSheet, Alert, KeyboardAvoidingView, Platform, useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { VideoTileThumb } from '@/components/media/media-tile';
import { PostCarousel } from '@/components/media/post-carousel';
import { createPost, Post, OwnerType } from '@/services/post.service';

// Matches MAX_POST_MEDIA on the server (backend/src/config/multer.ts).
const MAX_SLIDES = 10;

type Props = {
    visible: boolean;
    ownerType: OwnerType;
    ownerId: string;
    showId?: string;
    onClose: () => void;
    onCreated: (post: Post) => void;
};

// A picked asset plus a stable list key (the same photo may be picked twice).
type Picked = { key: string; asset: ImagePicker.ImagePickerAsset };

const pickMedia = (limit: number) =>
    ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        quality: 0.85,
        allowsMultipleSelection: true,
        selectionLimit: limit,
        orderedSelection: true,
    });

const toPicked = (assets: ImagePicker.ImagePickerAsset[]): Picked[] =>
    assets.map(asset => ({
        key: `${asset.assetId ?? asset.uri}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
        asset,
    }));

// Multipart part for one asset. The server types the slide from the extension.
const toFile = (asset: ImagePicker.ImagePickerAsset) => {
    const isVideo = asset.type === 'video';
    const filename = asset.fileName ?? asset.uri.split('/').pop() ?? (isVideo ? 'video.mp4' : 'photo.jpg');
    const ext = filename.split('.').pop()?.toLowerCase() ?? (isVideo ? 'mp4' : 'jpg');
    const mime = asset.mimeType ?? (isVideo ? `video/${ext}` : `image/${ext}`);
    return { uri: asset.uri, name: filename, type: mime };
};

/**
 * Full compose flow for a new post: opens the media picker when shown (up to
 * ten photos/videos), then lets the user reorder the cover, add a caption, and
 * publish. Used by both the profile Posts tab and a show's media gallery (pass
 * showId to link the post to that show).
 */
export default function PostComposerModal({ visible, ownerType, ownerId, showId, onClose, onCreated }: Props) {
    const bg = useThemeColor({}, 'background');
    const textColor = useThemeColor({}, 'text');
    const borderColor = useThemeColor({}, 'icon');
    const { width } = useWindowDimensions();

    const [picked, setPicked] = useState<Picked[]>([]);
    const [caption, setCaption] = useState('');
    const [uploading, setUploading] = useState(false);

    // Launch the picker as soon as the composer opens; cancel closes it.
    useEffect(() => {
        if (!visible) { setPicked([]); setCaption(''); return; }
        let active = true;
        pickMedia(MAX_SLIDES)
            .then(result => {
                if (!active) return;
                if (result.canceled || !result.assets?.length) { onClose(); return; }
                setPicked(toPicked(result.assets.slice(0, MAX_SLIDES)));
            })
            .catch(() => { if (active) onClose(); });
        return () => { active = false; };
    }, [visible]);

    const addMore = async () => {
        const room = MAX_SLIDES - picked.length;
        if (room <= 0) return;
        try {
            const result = await pickMedia(room);
            if (result.canceled || !result.assets?.length) return;
            setPicked(prev => [...prev, ...toPicked(result.assets)].slice(0, MAX_SLIDES));
        } catch {
            // Picker dismissed or unavailable: keep what is already picked.
        }
    };

    const setAsCover = (key: string) => {
        setPicked(prev => {
            const idx = prev.findIndex(p => p.key === key);
            if (idx <= 0) return prev;
            const next = [...prev];
            const [item] = next.splice(idx, 1);
            next.unshift(item);
            return next;
        });
    };

    const remove = (key: string) => {
        setPicked(prev => (prev.length > 1 ? prev.filter(p => p.key !== key) : prev));
    };

    const handlePost = async () => {
        if (!picked.length || uploading) return;
        try {
            setUploading(true);
            const post = await createPost({
                files: picked.map(p => toFile(p.asset)),
                ownerType,
                ownerId,
                caption: caption.trim() || undefined,
                showId,
            });
            onCreated(post);
            onClose();
        } catch {
            Alert.alert('Upload failed', 'Could not publish this post. Please try again.');
        } finally {
            setUploading(false);
        }
    };

    return (
        <Modal visible={visible && picked.length > 0} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
            <SafeAreaView style={[styles.container, { backgroundColor: bg }]}>
                <View style={[styles.header, { borderBottomColor: borderColor + '33' }]}>
                    <TouchableOpacity onPress={onClose} hitSlop={8} style={styles.iconBtn}>
                        <Ionicons name="close" size={24} color={textColor} />
                    </TouchableOpacity>
                    <ThemedText style={styles.headerTitle}>New Post</ThemedText>
                    <TouchableOpacity onPress={handlePost} hitSlop={8} disabled={uploading} style={styles.postBtn}>
                        {uploading
                            ? <ActivityIndicator size="small" color="#fff" />
                            : <ThemedText style={styles.postBtnText}>Post</ThemedText>}
                    </TouchableOpacity>
                </View>

                <KeyboardAvoidingView
                    style={{ flex: 1 }}
                    behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                >
                    <ScrollView keyboardShouldPersistTaps="handled">
                        {/* Keyed on the order so a reorder/remove resets to the cover. */}
                        <PostCarousel
                            key={picked.map(p => p.key).join('|')}
                            slides={picked.map(({ key, asset }) => ({
                                key,
                                uri: asset.uri,
                                type: asset.type === 'video' ? 'VIDEO' : 'PHOTO',
                            }))}
                            width={width}
                        />

                        <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={styles.strip}
                        >
                            {picked.map(({ key, asset }, i) => (
                                <TouchableOpacity key={key} onPress={() => setAsCover(key)} activeOpacity={0.8}>
                                    {asset.type === 'video'
                                        ? <VideoTileThumb uri={asset.uri} style={styles.thumb} />
                                        : <Image source={{ uri: asset.uri }} style={styles.thumb} contentFit="cover" />}
                                    {i === 0 && (
                                        <View style={styles.coverTag}>
                                            <ThemedText style={styles.coverTagText}>Cover</ThemedText>
                                        </View>
                                    )}
                                    {picked.length > 1 && (
                                        <TouchableOpacity style={styles.removeBtn} onPress={() => remove(key)} hitSlop={6}>
                                            <Ionicons name="close" size={12} color="#fff" />
                                        </TouchableOpacity>
                                    )}
                                </TouchableOpacity>
                            ))}
                            {picked.length < MAX_SLIDES && (
                                <TouchableOpacity
                                    style={[styles.thumb, styles.addTile, { borderColor: borderColor + '55' }]}
                                    onPress={addMore}
                                >
                                    <Ionicons name="add" size={24} color={borderColor} />
                                </TouchableOpacity>
                            )}
                        </ScrollView>
                        {picked.length > 1 && (
                            <ThemedText style={[styles.hint, { color: borderColor }]}>
                                Tap a photo to make it the cover · {picked.length}/{MAX_SLIDES}
                            </ThemedText>
                        )}

                        <TextInput
                            style={[styles.caption, { color: textColor, borderColor: borderColor + '33' }]}
                            placeholder="Write a caption..."
                            placeholderTextColor={borderColor}
                            value={caption}
                            onChangeText={setCaption}
                            multiline
                            maxLength={2200}
                        />
                        {showId && (
                            <View style={styles.linkedRow}>
                                <Ionicons name="musical-notes" size={14} color={borderColor} />
                                <ThemedText style={[styles.linkedText, { color: borderColor }]}>
                                    This post will be linked to the show
                                </ThemedText>
                            </View>
                        )}
                    </ScrollView>
                </KeyboardAvoidingView>
            </SafeAreaView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 12,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    iconBtn: { width: 44, height: 32, justifyContent: 'center' },
    headerTitle: { fontSize: 16, fontWeight: '700' },
    postBtn: {
        minWidth: 44,
        height: 32,
        paddingHorizontal: 14,
        borderRadius: 16,
        backgroundColor: '#4A90D9',
        alignItems: 'center',
        justifyContent: 'center',
    },
    postBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    strip: { gap: 8, paddingHorizontal: 16, paddingTop: 12 },
    thumb: { width: 64, height: 64, borderRadius: 8, backgroundColor: '#1e1e1e' },
    addTile: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderStyle: 'dashed',
        alignItems: 'center',
        justifyContent: 'center',
    },
    coverTag: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        paddingVertical: 2,
        borderBottomLeftRadius: 8,
        borderBottomRightRadius: 8,
        backgroundColor: 'rgba(0,0,0,0.6)',
    },
    coverTagText: { color: '#fff', fontSize: 10, fontWeight: '700', textAlign: 'center', lineHeight: 13 },
    removeBtn: {
        position: 'absolute',
        top: 3,
        right: 3,
        width: 18,
        height: 18,
        borderRadius: 9,
        backgroundColor: 'rgba(0,0,0,0.65)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    hint: { fontSize: 12, paddingHorizontal: 16, paddingTop: 6 },
    caption: {
        margin: 16,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: 10,
        padding: 12,
        fontSize: 15,
        minHeight: 80,
        textAlignVertical: 'top',
    },
    linkedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingBottom: 16 },
    linkedText: { fontSize: 12 },
});
