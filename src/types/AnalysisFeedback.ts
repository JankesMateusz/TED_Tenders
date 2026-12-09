/** Ocena wyniku analizy wystawiana przez człowieka (kolekcja `analysisFeedback`, dostęp tylko przez funkcje). */
export type VerdictRating = 'ok' | 'too_lenient' | 'too_strict';
export type ItemRating = 'ok' | 'wrong' | 'wrong_qty';

export interface MissingItem {
    category: string;
    quantity: number | null;
    description: string;
}

/** Dane wysyłane do zapisu; `itemRatings` odnoszą się do indeksów `result.items` ocenianego wyniku. */
export interface FeedbackInput {
    verdictRating: VerdictRating | null;
    itemRatings: { index: number; rating: ItemRating }[];
    missing: MissingItem[];
    note: string;
}

/** Własna, zapisana wcześniej ocena (odpowiedź `getAnalysisFeedback`). */
export interface StoredFeedback extends FeedbackInput {
    docId: string;
    updatedAt: string | null;
    /** Przebieg analizy, którego dotyczy ocena; inny niż bieżący = wynik zmienił się po ocenie. */
    runId: string | null;
    verdict: string | null;
    revision: number;
}
