import { TouchableOpacity, StyleSheet, useColorScheme } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemedText } from '@/components/themed-text';
import { Ranker, setRanker, useRanker } from '@/hooks/use-ranker';

type Props = {
    /** What the server says actually ranked the last response (it may have fallen back). */
    answered?: Ranker | null;
};

/**
 * Dev-only pill: tap to switch learned <-> legacy ranking. Shows "fallback" when
 * learned was asked for but the heuristic answered (ranking service down or slow).
 * Renders nothing in production builds.
 */
export default function RankerToggle({ answered }: Props) {
    const ranker = useRanker();
    const isDark = useColorScheme() === 'dark';
    if (!__DEV__ || !ranker) return null;

    const fellBack = ranker === 'learned' && answered === 'legacy';
    const label = ranker === 'learned' ? 'Learned' : 'Legacy';

    return (
        <TouchableOpacity
            style={[styles.pill, { backgroundColor: isDark ? '#2a2a2a' : '#f0f0f0' }]}
            onPress={() => setRanker(ranker === 'learned' ? 'legacy' : 'learned')}
            activeOpacity={0.7}
            accessibilityLabel={`Ranking: ${label}. Tap to switch.`}
        >
            <Ionicons
                name={ranker === 'learned' ? 'sparkles-outline' : 'time-outline'}
                size={12}
                color={fellBack ? '#D98E04' : '#4A90D9'}
                style={styles.icon}
            />
            <ThemedText style={styles.text}>
                {`Ranking: ${label}${fellBack ? ' (fallback)' : ''}`}
            </ThemedText>
        </TouchableOpacity>
    );
}

const styles = StyleSheet.create({
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
    },
    icon: { marginRight: 4 },
    text: { fontSize: 11, opacity: 0.7 },
});
