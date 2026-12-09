import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { CpvMatcher, CpvPreferences, EMPTY_CPV_PREFERENCES, createCpvMatcher } from '../utils/cpvMatcher';
import { CpvNodeChoice, setCpvNodeChoice } from '../utils/cpvPreferences';
import { CpvLastChange, subscribeToCpvSettings, updateCpvSettings } from '../utils/cpvPreferencesApi';

const LOAD_ERROR = 'Nie udało się wczytać listy kodów CPV.';
const SAVE_ERROR = 'Nie udało się zapisać kodów CPV. Spróbuj ponownie.';

type Change = (current: CpvPreferences) => CpvPreferences;

interface CpvPreferencesContextType {
    /** Wspólne zmiany względem zbioru domyślnego. */
    preferences: CpvPreferences;
    /** Czy kod CPV należy do „naszych CPV” (zbiór domyślny + dodane − odjęte, najdłuższy prefiks wygrywa). */
    matchesCpv: CpvMatcher;
    /** Czy lista różni się od zbioru domyślnego. */
    isCustomized: boolean;
    /** Wspólną listę edytuje tylko administrator. */
    canEdit: boolean;
    lastChange: CpvLastChange | null;
    setNodeChoice: (node: string, choice: CpvNodeChoice) => void;
    resetToDefault: () => void;
    error: string | null;
}

const CpvPreferencesContext = createContext<CpvPreferencesContextType | undefined>(undefined);

export const CpvPreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { user, role } = useAuth();
    const uid = user?.uid ?? null;
    const email = user?.email ?? null;
    const canEdit = role === 'admin' && email !== null;
    const [preferences, setPreferences] = useState<CpvPreferences>(EMPTY_CPV_PREFERENCES);
    const [lastChange, setLastChange] = useState<CpvLastChange | null>(null);
    const [error, setError] = useState<string | null>(null);
    // Widoczny stan = ostatni stan z serwera + własne zmiany, które jeszcze się zapisują
    const server = useRef<CpvPreferences>(EMPTY_CPV_PREFERENCES);
    const pending = useRef<Change[]>([]);
    // Zapisy idą po kolei, w kolejności kliknięć
    const queue = useRef<Promise<void>>(Promise.resolve());

    const render = useCallback(() => {
        setPreferences(pending.current.reduce((state, change) => change(state), server.current));
    }, []);

    useEffect(() => {
        server.current = EMPTY_CPV_PREFERENCES;
        render();
        setLastChange(null);
        setError(null);
        if (!uid) return;
        return subscribeToCpvSettings(
            (next, change) => {
                server.current = next;
                setLastChange(change);
                render();
            },
            (cause) => {
                console.error('Błąd wczytywania kodów CPV:', cause);
                setError(LOAD_ERROR);
            }
        );
    }, [uid, render]);

    const persist = useCallback(
        (change: Change) => {
            if (!canEdit || !uid || !email) return;
            pending.current.push(change);
            render();
            setError(null);
            queue.current = queue.current
                .then(() => updateCpvSettings(change, { uid, email }))
                .catch((cause) => {
                    console.error('Błąd zapisu kodów CPV:', cause);
                    setError(SAVE_ERROR);
                })
                .then(() => {
                    pending.current = pending.current.filter((entry) => entry !== change);
                    render();
                });
        },
        [canEdit, uid, email, render]
    );

    const setNodeChoice = useCallback(
        (node: string, choice: CpvNodeChoice) => persist((current) => setCpvNodeChoice(current, node, choice)),
        [persist]
    );

    const resetToDefault = useCallback(() => persist(() => EMPTY_CPV_PREFERENCES), [persist]);

    const matchesCpv = useMemo(() => createCpvMatcher(preferences), [preferences]);

    const value = useMemo<CpvPreferencesContextType>(
        () => ({
            preferences,
            matchesCpv,
            isCustomized: preferences.added.length > 0 || preferences.removed.length > 0,
            canEdit,
            lastChange,
            setNodeChoice,
            resetToDefault,
            error
        }),
        [preferences, matchesCpv, canEdit, lastChange, setNodeChoice, resetToDefault, error]
    );

    return <CpvPreferencesContext.Provider value={value}>{children}</CpvPreferencesContext.Provider>;
};

export const useCpvPreferences = (): CpvPreferencesContextType => {
    const context = useContext(CpvPreferencesContext);
    if (!context) throw new Error('useCpvPreferences musi być użyty wewnątrz CpvPreferencesProvider');
    return context;
};
