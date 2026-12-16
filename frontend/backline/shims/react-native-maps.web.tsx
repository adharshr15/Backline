import { View, StyleSheet, ViewProps } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemedText } from '@/components/themed-text';

/**
 * Web stand-in for react-native-maps, which has no web implementation.
 * metro.config.js swaps it in for web bundles only; native builds use the real
 * package. Maps render as a labelled placeholder of the same size; markers
 * render nothing.
 */
export default function MapView({ style }: ViewProps & Record<string, unknown>) {
    return (
        <View style={[styles.box, style]}>
            <Ionicons name="map-outline" size={20} color="#888" />
            <ThemedText style={styles.text}>Map available in the mobile app</ThemedText>
        </View>
    );
}

export const Marker = (_props: Record<string, unknown>) => null;
export const Callout = (_props: Record<string, unknown>) => null;
export const PROVIDER_GOOGLE = 'google';
export const PROVIDER_DEFAULT = null;

const styles = StyleSheet.create({
    box: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#8881', gap: 4 },
    text: { fontSize: 12, opacity: 0.6 },
});
