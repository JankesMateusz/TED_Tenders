import { useSyncExternalStore } from 'react';
import { IT_CPV_CODES } from './cpvCodes';
import { normalizeCpv } from './cpvFilter';

type Dictionary = Record<string, string>;

// Pełny słownik CPV (ok. 0,4 MB) to osobna paczka: ładujemy go dopiero, gdy trzeba nazwać kod spoza listy IT,
// więc przy domyślnym filtrze IT nie jest pobierany w ogóle.
let dictionary: Dictionary | null = null;
let loadStarted = false;
const listeners = new Set<() => void>();

const ensureLoaded = (): void => {
    if (loadStarted) return;
    loadStarted = true;
    import('../data/cpvDictionary.json')
        .then((module) => {
            dictionary = module.default as Dictionary;
            listeners.forEach((listener) => listener());
        })
        .catch((error) => console.error('Nie udało się wczytać słownika CPV:', error));
};

/**
 * Nazwa kodu CPV: najpierw lista IT (bez ładowania czegokolwiek), potem pełny słownik, a gdy go jeszcze nie ma
 * albo kodu w nim brak, sam kod. Komponenty pokazujące nazwy wywołują `useCpvNamesVersion()`, żeby odświeżyć się po wczytaniu.
 */
export const getCpvName = (code: string): string => {
    const key = normalizeCpv(code);
    const itName = IT_CPV_CODES[key];
    if (itName) return itName;
    if (dictionary) return dictionary[key] ?? code;
    ensureLoaded();
    return code;
};

const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** Zmienia się raz, gdy pełny słownik zostanie wczytany; służy do odświeżenia widoków z nazwami CPV. */
export const useCpvNamesVersion = (): Dictionary | null => useSyncExternalStore(subscribe, () => dictionary);
