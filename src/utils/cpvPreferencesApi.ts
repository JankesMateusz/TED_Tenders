import { Timestamp, Unsubscribe, doc, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { CpvPreferences } from './cpvMatcher';

const NODE_PATTERN = /^\d{2,8}$/;

/** Wspólna lista kodów CPV całego zespołu. */
const cpvSettingsDoc = () => doc(db, 'settings', 'cpv');

export interface CpvLastChange {
    email: string;
    at: Date;
}

const nodesFrom = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && NODE_PATTERN.test(entry)) : [];

const preferencesFrom = (data: Record<string, unknown> | undefined): CpvPreferences => ({
    added: nodesFrom(data?.added),
    removed: nodesFrom(data?.removed)
});

/** Nasłuchuje wspólnej listy; brak dokumentu oznacza zbiór domyślny. */
export const subscribeToCpvSettings = (
    onData: (preferences: CpvPreferences, lastChange: CpvLastChange | null) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        cpvSettingsDoc(),
        (snapshot) => {
            const data = snapshot.data({ serverTimestamps: 'estimate' });
            const lastChange =
                typeof data?.updatedByEmail === 'string' && data.updatedAt instanceof Timestamp
                    ? { email: data.updatedByEmail, at: data.updatedAt.toDate() }
                    : null;
            onData(preferencesFrom(data), lastChange);
        },
        onError
    );

/** Nakłada zmianę na aktualny stan z serwera (transakcja), żeby równoległe edycje się nie nadpisywały. */
export const updateCpvSettings = (
    change: (current: CpvPreferences) => CpvPreferences,
    author: { uid: string; email: string }
): Promise<void> =>
    runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(cpvSettingsDoc());
        const next = change(preferencesFrom(snapshot.data()));
        transaction.set(cpvSettingsDoc(), {
            added: [...next.added],
            removed: [...next.removed],
            updatedBy: author.uid,
            updatedByEmail: author.email,
            updatedAt: serverTimestamp()
        });
    });
