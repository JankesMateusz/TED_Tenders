import { Unsubscribe, doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { CpvPreferences } from './cpvMatcher';

const NODE_PATTERN = /^\d{2,8}$/;

const nodesFrom = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && NODE_PATTERN.test(entry)) : [];

/** Nasłuchuje własnych kodów CPV; brak dokumentu oznacza zbiór domyślny. */
export const subscribeToCpvPreferences = (
    uid: string,
    onData: (preferences: CpvPreferences) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        doc(db, 'userCpv', uid),
        (snapshot) => {
            const data = snapshot.data();
            onData({ added: nodesFrom(data?.added), removed: nodesFrom(data?.removed) });
        },
        onError
    );

export const saveCpvPreferences = (uid: string, preferences: CpvPreferences): Promise<void> =>
    setDoc(doc(db, 'userCpv', uid), {
        added: [...preferences.added],
        removed: [...preferences.removed],
        updatedAt: serverTimestamp()
    });
