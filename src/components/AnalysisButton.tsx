import React, { useState } from 'react';
import { Tender } from '../types/Tender';
import { useAuth } from '../context/AuthContext';
import { analysisAction, ANALYSIS_UI_ENABLED, ANONYMOUS_ANALYSIS_HINT } from '../utils/analysis';
import { analyzeTender, cancelAnalysisWait } from '../utils/tendersApi';
import UploadAnalysisButton from './UploadAnalysisButton';
import styles from './Tenders.module.css';

type Props = {
    tender: Tender;
    /** False, gdy przetargu nie ma już w bazie wspólnej (kopia z zakładki „Zapisane"): serwer nie ma czego analizować. */
    canAnalyze: boolean;
    /** Otwiera okno szczegółów oceny. Bez niego przycisk „Ocena" się nie pojawia. */
    onOpenAssessment?: (tender: Tender) => void;
};

/** Komunikat błędu z serwera (po polsku) albo ogólny, gdy błąd nie pochodzi z naszej funkcji. */
const errorMessage = (error: unknown, fallback: string): string => {
    const failure = error as { code?: string; message?: string };
    return failure?.code?.startsWith('functions/') && failure.message ? failure.message : fallback;
};

/**
 * Główny przycisk analizy w wierszu odnośników karty (plan 12.2): „Analizuj" → „Analizuję…" → „Czekam na dokumenty"
 * (z anulowaniem i „Analizuj teraz") → „Ocena". Wynik pojawia się na karcie sam przez nasłuch bazy.
 */
const AnalysisButton: React.FC<Props> = ({ tender, canAnalyze, onOpenAssessment }) => {
    const { user } = useAuth();
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    const action = analysisAction(tender, {
        enabled: ANALYSIS_UI_ENABLED,
        isRealAccount: Boolean(user && !user.isAnonymous),
        canAnalyze
    });
    if (!action) return null;

    const run = async (task: () => Promise<string | null>) => {
        setBusy(true);
        setMessage(null);
        try {
            setMessage(await task());
        } catch (error) {
            setMessage(errorMessage(error, 'Nie udało się wykonać operacji'));
        } finally {
            setBusy(false);
        }
    };

    const start = (options: { force?: boolean; skipQuiet?: boolean }) =>
        run(async () => {
            const result = await analyzeTender(tender.id, options);
            if (result.state === 'already-running') return 'Analiza już trwa';
            if (result.state === 'exists') return 'Ten przetarg ma już wynik';
            return null;
        });

    const stopWaiting = () => run(async () => ((await cancelAnalysisWait(tender.id)) ? null : 'Przetarg już nie czeka na dokumenty'));

    const handleClick = () => {
        switch (action.kind) {
            case 'analyze':
                return start({});
            case 'reanalyze':
                return start({ force: true });
            case 'waiting':
                return stopWaiting();
            case 'open':
                return onOpenAssessment?.(tender);
        }
    };

    if (action.kind === 'open' && !onOpenAssessment) return null;

    const disabled = action.disabled || busy;
    return (
        <>
            <button type="button" className={styles.analysisButton} onClick={handleClick} disabled={disabled} title={action.title}>
                {busy ? '…' : action.label}
                {action.kind === 'waiting' && !disabled ? ' ✕' : ''}
            </button>
            {action.kind === 'waiting' && (
                <button
                    type="button"
                    className={styles.analysisButton}
                    onClick={() => start({ force: true, skipQuiet: true })}
                    disabled={disabled}
                    title={action.disabled ? ANONYMOUS_ANALYSIS_HINT : 'Uruchom analizę teraz, nawet jeśli zamawiający mógł jeszcze nie dodać wszystkich plików'}
                >
                    Analizuj teraz
                </button>
            )}
            {(action.kind === 'analyze' || action.kind === 'reanalyze') && (
                <UploadAnalysisButton docId={tender.id} disabled={action.disabled} disabledTitle={ANONYMOUS_ANALYSIS_HINT} />
            )}
            {message && <span className={styles.systemBadge} role="status">{message}</span>}
        </>
    );
};

export default AnalysisButton;
