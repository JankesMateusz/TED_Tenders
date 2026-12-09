export type AnalysisStatus = 'queued' | 'resolving' | 'waiting_documents' | 'analyzing' | 'done' | 'failed' | 'needs_manual';

export type Verdict = 'WPISAĆ' | 'SPRAWDŹ' | 'ODPUŚCIĆ';

/**
 * Skrót stanu analizy dokumentacji (`tenders/{docId}.analysisSummary`, zapis tylko z serwera).
 * Pełny wynik jest w `analyses/{docId}` i czytany tylko przy otwartym oknie oceny.
 */
export interface AnalysisSummary {
    status: AnalysisStatus;
    verdict?: Verdict;
    /** Kod błędu z wspólnego słownika (np. `UNSUPPORTED_PLATFORM`), gdy analiza się nie powiodła. */
    errorCode?: string;
    finishedAt?: Date;
    /** Kiedy system sprawdzi dokumentację ponownie (stan `waiting_documents`). */
    nextCheckAt?: Date;
    /** Dokumentacja mogła być niepełna (analiza wymuszona przed spełnieniem warunku spokoju). */
    maybeIncomplete?: boolean;
    /** Lista plików zmieniła się po analizie. */
    stale?: boolean;
}
