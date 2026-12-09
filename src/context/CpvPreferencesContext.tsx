import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { CpvMatcher, CpvPreferences, EMPTY_CPV_PREFERENCES, createCpvMatcher } from '../utils/cpvMatcher';
import { CpvNodeChoice, setCpvNodeChoice } from '../utils/cpvPreferences';
import { saveCpvPreferences, subscribeToCpvPreferences } from '../utils/cpvPreferencesApi';

const LOAD_ERROR = 'Nie udało się wczytać Twoich kodów CPV.';
const SAVE_ERROR = 'Nie udało się zapisać kodów CPV. Spróbuj ponownie.';

interface CpvPreferencesContextType {
    preferences: CpvPreferences;
    /** Czy kod CPV należy do „moich CPV” (zbiór domyślny + dodane − odjęte, najdłuższy prefiks wygrywa). */
    matchesCpv: CpvMatcher;
    /** Czy użytkownik ma własne wpisy (czyli „moje CPV” różni się od zbioru domyślnego). */
    isCustomized: boolean;
    /** Gość anonimowy nie ma zapisu: zostaje przy zbiorze domyślnym. */
    canCustomize: boolean;
    setNodeChoice: (node: string, choice: CpvNodeChoice) => void;
    resetToDefault: () => void;
    error: string | null;
}

const CpvPreferencesContext = createContext<CpvPreferencesContextType | undefined>(undefined);

export const CpvPreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    const uid = user && !user.isAnonymous ? user.uid : null;
    const [preferences, setPreferences] = useState<CpvPreferences>(EMPTY_CPV_PREFERENCES);
    const [error, setError] = useState<string | null>(null);
    // Najnowszy stan, żeby szybkie kolejne zmiany składały się na siebie, zanim wróci odpowiedź z bazy
    const latest = useRef<CpvPreferences>(EMPTY_CPV_PREFERENCES);

    const apply = useCallback((next: CpvPreferences) => {
        latest.current = next;
        setPreferences(next);
    }, []);

    useEffect(() => {
        apply(EMPTY_CPV_PREFERENCES);
        setError(null);
        if (!uid) return;
        return subscribeToCpvPreferences(uid, apply, (cause) => {
            console.error('Błąd wczytywania kodów CPV:', cause);
            setError(LOAD_ERROR);
        });
    }, [uid, apply]);

    const persist = useCallback(
        (next: CpvPreferences) => {
            if (!uid || next === latest.current) return;
            const previous = latest.current;
            apply(next);
            setError(null);
            saveCpvPreferences(uid, next).catch((cause) => {
                console.error('Błąd zapisu kodów CPV:', cause);
                if (latest.current === next) apply(previous);
                setError(SAVE_ERROR);
            });
        },
        [uid, apply]
    );

    const setNodeChoice = useCallback(
        (node: string, choice: CpvNodeChoice) => persist(setCpvNodeChoice(latest.current, node, choice)),
        [persist]
    );

    const resetToDefault = useCallback(() => persist({ added: [], removed: [] }), [persist]);

    const matchesCpv = useMemo(() => createCpvMatcher(preferences), [preferences]);

    const value = useMemo<CpvPreferencesContextType>(
        () => ({
            preferences,
            matchesCpv,
            isCustomized: preferences.added.length > 0 || preferences.removed.length > 0,
            canCustomize: uid !== null,
            setNodeChoice,
            resetToDefault,
            error
        }),
        [preferences, matchesCpv, uid, setNodeChoice, resetToDefault, error]
    );

    return <CpvPreferencesContext.Provider value={value}>{children}</CpvPreferencesContext.Provider>;
};

export const useCpvPreferences = (): CpvPreferencesContextType => {
    const context = useContext(CpvPreferencesContext);
    if (!context) throw new Error('useCpvPreferences musi być użyty wewnątrz CpvPreferencesProvider');
    return context;
};
