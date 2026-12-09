import { isItRelatedCpv, normalizeCpv } from './cpvFilter';

/**
 * Wspólne zmiany kodów CPV zespołu. Wpisy to „węzły” drzewa CPV: prefiks 2–8 cyfr bez końcowych zer
 * (np. "30" dział, "3021" klasa, "30213" kategoria), więc jeden wpis obejmuje całą gałąź.
 */
export interface CpvPreferences {
    added: readonly string[];
    removed: readonly string[];
}

export type CpvMatcher = (code: string) => boolean;

export const EMPTY_CPV_PREFERENCES: CpvPreferences = { added: [], removed: [] };

const MIN_NODE_LENGTH = 2;
const CODE_LENGTH = 8;

/** Kod CPV (z cyfrą kontrolną lub bez) → węzeł: cyfry bez końcowych zer, co najmniej 2. Zwraca null dla błędnego kodu. */
export const toCpvNode = (code: string): string | null => {
    const digits = normalizeCpv(code);
    if (!/^\d{8}$/.test(digits) && !/^\d{2,7}$/.test(digits)) return null;
    const stripped = digits.replace(/0+$/, '');
    return stripped.length >= MIN_NODE_LENGTH ? stripped : digits.slice(0, MIN_NODE_LENGTH);
};

/**
 * Czy przetarg z tym kodem mieści się w „naszych CPV”.
 * Wygrywa najdłuższy pasujący prefiks spośród wpisów zespołu (dodane / odjęte); przy tym samym prefiksie
 * w obu listach wygrywa „odjęte”. Bez pasującego wpisu decyduje zbiór domyślny (kody IT).
 */
export const createCpvMatcher = (preferences: CpvPreferences = EMPTY_CPV_PREFERENCES): CpvMatcher => {
    // true = uwzględnij, false = pomiń; „odjęte” nadpisuje „dodane” dla tego samego węzła
    const rules = new Map<string, boolean>();
    for (const node of preferences.added) rules.set(node, true);
    for (const node of preferences.removed) rules.set(node, false);

    if (rules.size === 0) return isItRelatedCpv;

    return (code: string): boolean => {
        const digits = normalizeCpv(code ?? '');
        if (!/^\d{8}$/.test(digits)) return false;
        for (let length = CODE_LENGTH; length >= MIN_NODE_LENGTH; length--) {
            const decision = rules.get(digits.slice(0, length));
            if (decision !== undefined) return decision;
        }
        return isItRelatedCpv(digits);
    };
};
