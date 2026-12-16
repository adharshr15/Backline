/**
 * Web stand-in for expo-secure-store, which has no web implementation.
 * metro.config.js swaps it in for web bundles only; native builds keep the
 * real keychain/keystore-backed store.
 *
 * Backed by localStorage: readable by any script on the page, which is the
 * usual trade-off for bearer tokens in a web app and fine for the dev build.
 */
const store = (): Storage | null => {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
        return null; // storage disabled (private mode, blocked site data)
    }
};

const PREFIX = 'securestore.';

export const getItemAsync = async (key: string): Promise<string | null> => store()?.getItem(PREFIX + key) ?? null;

export const setItemAsync = async (key: string, value: string): Promise<void> => {
    store()?.setItem(PREFIX + key, value);
};

export const deleteItemAsync = async (key: string): Promise<void> => {
    store()?.removeItem(PREFIX + key);
};

export const isAvailableAsync = async (): Promise<boolean> => store() !== null;
