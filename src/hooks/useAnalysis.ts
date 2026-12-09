import { useEffect, useState } from 'react';
import { Analysis } from '../types/Analysis';
import { analysisFromDoc } from '../utils/analysisDetails';
import { subscribeAnalysis } from '../utils/tendersApi';

export interface AnalysisState {
    /** True do pierwszej odpowiedzi bazy. */
    loading: boolean;
    /** Brak dokumentu (przetarg nie był analizowany albo wynik wygasł). */
    analysis: Analysis | undefined;
    error: boolean;
}

/** Pełny wynik analizy przetargu na żywo. Subskrypcja trwa tylko, gdy komponent jest zamontowany (okno oceny otwarte). */
export const useAnalysis = (docId: string): AnalysisState => {
    const [state, setState] = useState<AnalysisState>({ loading: true, analysis: undefined, error: false });

    useEffect(() => {
        setState({ loading: true, analysis: undefined, error: false });
        return subscribeAnalysis(
            docId,
            (data) => setState({ loading: false, analysis: analysisFromDoc(data), error: false }),
            () => setState({ loading: false, analysis: undefined, error: true })
        );
    }, [docId]);

    return state;
};
