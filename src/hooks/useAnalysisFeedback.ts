import { useCallback, useEffect, useState } from 'react';
import { Analysis } from '../types/Analysis';
import { FeedbackInput, ItemRating, MissingItem, StoredFeedback, VerdictRating } from '../types/AnalysisFeedback';
import { getAnalysisFeedback, saveAnalysisFeedback } from '../utils/tendersApi';

export const MAX_MISSING = 50;
export const MAX_NOTE = 5000;

/** Wiersz brakującej pozycji w formularzu: ilość jest tekstem, dopóki nie zostanie zwalidowana przy zapisie. */
export interface MissingRow extends Omit<MissingItem, 'quantity'> {
    key: number;
    quantity: string;
}

export type FeedbackStatus = { kind: 'idle' | 'saving' | 'error' | 'ok'; text?: string };

export interface FeedbackController {
    /** False dla sesji anonimowej i kont bez roli: ocena wymaga prawdziwego konta. */
    enabled: boolean;
    loaded: 'loading' | 'ready' | 'error';
    verdictRating: VerdictRating | null;
    toggleVerdictRating: (value: VerdictRating) => void;
    itemRatings: Record<number, ItemRating>;
    toggleItemRating: (index: number, value: ItemRating) => void;
    missing: MissingRow[];
    addMissing: () => void;
    updateMissing: (key: number, patch: Partial<MissingRow>) => void;
    removeMissing: (key: number) => void;
    note: string;
    setNote: (value: string) => void;
    /** Zapisana ocena dotyczyła wcześniejszego przebiegu analizy (oceny pozycji nie zostały przeniesione). */
    previousRun: boolean;
    saved: { at: string | null } | null;
    status: FeedbackStatus;
    save: () => Promise<void>;
}

let nextKey = 1;
const emptyRow = (): MissingRow => ({ key: nextKey++, category: '', quantity: '', description: '' });
const rowIsBlank = (row: MissingRow): boolean => !row.category.trim() && !row.quantity.trim() && !row.description.trim();

const FEEDBACK_ERROR = 'Nie udało się zapisać oceny';

/** Komunikat dla użytkownika: błędy walidacji i stanu przychodzą z serwera po polsku, reszta jest ogólna. */
const failureMessage = (failure: unknown): string => {
    const { code } = failure as { code?: string };
    return code === 'functions/invalid-argument' || code === 'functions/failed-precondition' ? (failure as Error).message : FEEDBACK_ERROR;
};

/**
 * Ocena wyniku analizy przez człowieka (materiał do poprawiania kodu i promptu silnika): trafność werdyktu, ocena każdej
 * wykrytej pozycji, brakujące pozycje i notatka. Jeden stan dla całego okna, bo elementy oceny leżą w dwóch miejscach
 * (werdykt i notatka w lewej kolumnie, oceny pozycji w tabeli). Zapis idzie przez funkcję, która sama dołącza migawkę
 * wyniku i wersje silnika.
 */
export const useAnalysisFeedback = (docId: string, analysis: Analysis | undefined, enabled: boolean): FeedbackController => {
    const runId = analysis?.runId;
    const [loaded, setLoaded] = useState<'loading' | 'ready' | 'error'>(enabled ? 'loading' : 'ready');
    const [verdictRating, setVerdictRating] = useState<VerdictRating | null>(null);
    const [itemRatings, setItemRatings] = useState<Record<number, ItemRating>>({});
    const [missing, setMissing] = useState<MissingRow[]>([]);
    const [note, setNoteState] = useState('');
    const [previousRun, setPreviousRun] = useState(false);
    const [saved, setSaved] = useState<{ at: string | null } | null>(null);
    const [status, setStatus] = useState<FeedbackStatus>({ kind: 'idle' });

    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        setLoaded('loading');
        getAnalysisFeedback(docId).then(
            (stored: StoredFeedback | null) => {
                if (cancelled) return;
                if (stored) {
                    // Oceny pozycji wskazują indeksy w wyniku, którego dotyczyły; po ponownej analizie mogłyby trafić w inne pozycje
                    const sameRun = Boolean(runId) && stored.runId === runId;
                    setPreviousRun(!sameRun);
                    setVerdictRating(stored.verdictRating);
                    setItemRatings(sameRun ? Object.fromEntries(stored.itemRatings.map(({ index, rating }) => [index, rating])) : {});
                    setMissing(stored.missing.map((entry) => ({ key: nextKey++, category: entry.category, quantity: entry.quantity === null ? '' : String(entry.quantity), description: entry.description })));
                    setNoteState(stored.note);
                    setSaved({ at: stored.updatedAt });
                }
                setLoaded('ready');
            },
            () => { if (!cancelled) setLoaded('error'); }
        );
        return () => { cancelled = true; };
    }, [docId, enabled, runId]);

    const touch = useCallback(() => setStatus({ kind: 'idle' }), []);

    const toggleVerdictRating = useCallback((value: VerdictRating) => {
        touch();
        setVerdictRating((current) => (current === value ? null : value));
    }, [touch]);

    const toggleItemRating = useCallback((index: number, value: ItemRating) => {
        touch();
        setItemRatings((current) => {
            const next = { ...current };
            if (current[index] === value) delete next[index];
            else next[index] = value;
            return next;
        });
    }, [touch]);

    const addMissing = useCallback(() => { touch(); setMissing((rows) => (rows.length < MAX_MISSING ? [...rows, emptyRow()] : rows)); }, [touch]);
    const updateMissing = useCallback((key: number, patch: Partial<MissingRow>) => {
        touch();
        setMissing((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    }, [touch]);
    const removeMissing = useCallback((key: number) => { touch(); setMissing((rows) => rows.filter((row) => row.key !== key)); }, [touch]);
    const setNote = useCallback((value: string) => { touch(); setNoteState(value); }, [touch]);

    const save = useCallback(async () => {
        const parsed: MissingItem[] = [];
        for (const row of missing.filter((candidate) => !rowIsBlank(candidate))) {
            const category = row.category.trim();
            if (!category) return setStatus({ kind: 'error', text: 'Przy brakującej pozycji podaj kategorię.' });
            const quantity = row.quantity.trim() === '' ? null : Number(row.quantity);
            if (quantity !== null && (!Number.isFinite(quantity) || quantity < 0)) {
                return setStatus({ kind: 'error', text: 'Ilość brakującej pozycji musi być liczbą od zera.' });
            }
            parsed.push({ category, quantity, description: row.description.trim() });
        }
        const input: FeedbackInput = {
            verdictRating,
            itemRatings: Object.entries(itemRatings).map(([index, rating]) => ({ index: Number(index), rating })),
            missing: parsed,
            note: note.trim(),
        };
        if (!input.verdictRating && input.itemRatings.length === 0 && parsed.length === 0 && !input.note) {
            return setStatus({ kind: 'error', text: 'Zaznacz coś albo napisz notatkę.' });
        }
        setStatus({ kind: 'saving' });
        try {
            await saveAnalysisFeedback(docId, input);
            setPreviousRun(false);
            setSaved({ at: new Date().toISOString() });
            setStatus({ kind: 'ok', text: 'Zapisano ocenę' });
        } catch (failure) {
            setStatus({ kind: 'error', text: failureMessage(failure) });
        }
    }, [docId, missing, verdictRating, itemRatings, note]);

    return {
        enabled, loaded, verdictRating, toggleVerdictRating, itemRatings, toggleItemRating,
        missing, addMissing, updateMissing, removeMissing, note, setNote, previousRun, saved, status, save,
    };
};
