import { CpvPreferences } from './cpvMatcher';

/** Limit wpisów na listę; ten sam co w regułach Firestore (settings/cpv). */
export const MAX_CPV_NODES = 500;

export type CpvNodeChoice = 'include' | 'exclude' | 'inherit';

/** Co użytkownik ustawił wprost dla węzła; 'inherit' = brak własnego wpisu (decyduje nadrzędny wpis albo zbiór domyślny). */
export const getCpvNodeChoice = (preferences: CpvPreferences, node: string): CpvNodeChoice => {
    if (preferences.removed.includes(node)) return 'exclude';
    if (preferences.added.includes(node)) return 'include';
    return 'inherit';
};

/**
 * Ustawia wybór dla węzła. Wpisy podrzędne (węzły zaczynające się od tego węzła) są kasowane, bo świadomy wybór
 * dla całej gałęzi ma nadpisać dawne wyjątki. Zwraca te same preferencje, gdy nic się nie zmienia albo lista
 * przekroczyłaby limit.
 */
export const setCpvNodeChoice = (
    preferences: CpvPreferences,
    node: string,
    choice: CpvNodeChoice
): CpvPreferences => {
    const outside = (list: readonly string[]) => list.filter((entry) => !entry.startsWith(node));
    const added = outside(preferences.added);
    const removed = outside(preferences.removed);
    if (choice === 'include') added.push(node);
    if (choice === 'exclude') removed.push(node);
    if (added.length > MAX_CPV_NODES || removed.length > MAX_CPV_NODES) return preferences;
    const unchanged =
        added.length === preferences.added.length &&
        removed.length === preferences.removed.length &&
        added.every((entry, index) => entry === preferences.added[index]) &&
        removed.every((entry, index) => entry === preferences.removed[index]);
    return unchanged ? preferences : { added, removed };
};
