import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Dev-only switch between the learned rankers and the original heuristics, for
 * demos and side-by-side checks. Production builds never send `ranker`, so the
 * server's default applies (learned when the ranking service is configured).
 *
 * One value shared by every screen that ranks (Home feed, Explore search), kept
 * across reloads.
 */
export type Ranker = 'learned' | 'legacy';

const KEY = 'dev.ranker';
let current: Ranker = 'learned';
let loaded = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());

const load = async () => {
    if (loaded) return;
    loaded = true;
    try {
        const saved = await AsyncStorage.getItem(KEY);
        if (saved === 'learned' || saved === 'legacy') {
            current = saved;
            notify();
        }
    } catch {}
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    load();
    return () => { listeners.delete(listener); };
};

export const setRanker = (r: Ranker) => {
    current = r;
    notify();
    AsyncStorage.setItem(KEY, r).catch(() => {});
};

/** The ranker to request: undefined outside development builds. */
export function useRanker(): Ranker | undefined {
    const ranker = useSyncExternalStore(subscribe, () => current);
    return __DEV__ ? ranker : undefined;
}
