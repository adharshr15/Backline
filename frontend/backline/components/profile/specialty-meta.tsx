import { useRef, useState } from 'react';
import { View, TouchableOpacity, StyleSheet, Modal, Pressable, Alert, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { ThemedText } from '@/components/themed-text';
import { useThemeColor } from '@/hooks/use-theme-color';
import { craftLabel } from '@/services/user.service';
import type { CraftRecommendation } from '@/services/user.service';
import type { ExploreCraft } from '@/services/explore.service';
import { profileStyles } from '@/app/(tabs)/profile/index';

interface Props {
    crafts?: ExploreCraft[] | null;
    /** Keyed by craft. */
    recommendations?: Record<string, CraftRecommendation>;
    /** Width of the header slot beside the avatar. */
    width: number;
    /** Who is being recommended, for the prompt. */
    personName: string;
    /** When set, tapping a specialty prompts the viewer to recommend (or un-recommend) it. */
    onToggleRecommend?: (craft: string) => void;
}

const withArticle = (label: string) => `${/^[AEIOU]/i.test(label) ? 'an' : 'a'} ${label}`;

/** The header slot beside a user's avatar: primary specialty, "+N" for the rest, or "User". */
export default function SpecialtyMeta({ crafts, recommendations, width, personName, onToggleRecommend }: Props) {
    const textColor = useThemeColor({}, 'text');
    const background = useThemeColor({}, 'background');
    const [sheetVisible, setSheetVisible] = useState(false);
    // Prompted once the sheet has closed: iOS drops an Alert raised while a Modal dismisses.
    const pendingPrompt = useRef<string | null>(null);

    if (!crafts?.length) {
        return <ThemedText style={[profileStyles.metaText, { width }]}>User</ThemedText>;
    }

    const prompt = (craft: string) => {
        if (!onToggleRecommend) return;
        const label = withArticle(craftLabel(craft));
        const rec = recommendations?.[craft];
        const count = rec?.count ?? 0;

        if (rec?.recommendedByViewer) {
            Alert.alert(`You recommend ${personName} as ${label}`, undefined, [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Remove', style: 'destructive', onPress: () => onToggleRecommend(craft) },
            ]);
        } else {
            Alert.alert(`Recommend ${personName}?`, `As ${label} · ${count} recommendation${count === 1 ? '' : 's'}`, [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Recommend', onPress: () => onToggleRecommend(craft) },
            ]);
        }
    };

    const pickFromSheet = (craft: string) => {
        setSheetVisible(false);
        // onDismiss only fires on iOS; elsewhere the Alert can show straight away.
        if (Platform.OS === 'ios') pendingPrompt.current = craft;
        else prompt(craft);
    };

    const onSheetDismiss = () => {
        const craft = pendingPrompt.current;
        pendingPrompt.current = null;
        if (craft) prompt(craft);
    };

    const primary = crafts[0];
    const extra = crafts.length - 1;

    return (
        <View style={[styles.slot, { width }]}>
            <TouchableOpacity
                style={styles.primary}
                onPress={() => (onToggleRecommend ? prompt(primary.craft) : setSheetVisible(true))}
                hitSlop={6}
            >
                <ThemedText style={profileStyles.metaText} numberOfLines={1}>{craftLabel(primary.craft)}</ThemedText>
            </TouchableOpacity>
            {extra > 0 && (
                <TouchableOpacity onPress={() => setSheetVisible(true)} hitSlop={6}>
                    <ThemedText style={[profileStyles.metaText, styles.more]}>+{extra}</ThemedText>
                </TouchableOpacity>
            )}

            <Modal
                visible={sheetVisible}
                transparent
                animationType="slide"
                onRequestClose={() => setSheetVisible(false)}
                onDismiss={onSheetDismiss}
            >
                <Pressable style={styles.backdrop} onPress={() => setSheetVisible(false)} />
                <SafeAreaView edges={['bottom']} style={[styles.sheet, { backgroundColor: background, borderColor: textColor }]}>
                    <ThemedText style={styles.sheetTitle}>Specialties</ThemedText>
                    {crafts.map(c => {
                        const rec = recommendations?.[c.craft];
                        return (
                            <TouchableOpacity
                                key={c.craft}
                                style={styles.sheetRow}
                                onPress={() => pickFromSheet(c.craft)}
                                disabled={!onToggleRecommend}
                            >
                                <ThemedText style={styles.sheetLabel}>
                                    {craftLabel(c.craft)}{c.forHire ? ' · For hire' : ''}
                                </ThemedText>
                                <View style={styles.sheetRight}>
                                    {rec?.recommendedByViewer && <Ionicons name="checkmark" size={16} color={textColor} />}
                                    <ThemedText style={styles.count}>👍 {rec?.count ?? 0}</ThemedText>
                                </View>
                            </TouchableOpacity>
                        );
                    })}
                </SafeAreaView>
            </Modal>
        </View>
    );
}

const styles = StyleSheet.create({
    slot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
    primary: { flexShrink: 1 },
    more: { fontWeight: '700' },
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
    sheet: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 8 },
    sheetTitle: { fontSize: 13, fontWeight: '600', letterSpacing: 0.5, opacity: 0.6, textTransform: 'uppercase', marginBottom: 8 },
    sheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12 },
    sheetLabel: { fontSize: 15 },
    sheetRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    count: { fontSize: 13, opacity: 0.7 },
});
