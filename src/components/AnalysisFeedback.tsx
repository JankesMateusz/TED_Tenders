import React, { useEffect, useId, useState } from 'react';
import { Analysis } from '../types/Analysis';
import { FeedbackInput, ItemRating, MissingItem, StoredFeedback, VerdictRating } from '../types/AnalysisFeedback';
import { getAnalysisFeedback, saveAnalysisFeedback } from '../utils/tendersApi';
import styles from './AnalysisFeedback.module.css';

type Props = {
    docId: string;
    analysis: Analysis;
    /** False dla sesji anonimowej i kont bez roli: ocena wymaga prawdziwego konta. */
    enabled: boolean;
};

const VERDICT_OPTIONS: { value: VerdictRating; label: string; title: string }[] = [
    { value: 'ok', label: 'Trafny', title: 'Werdykt modelu jest właściwy' },
    { value: 'too_lenient', label: 'Za łagodny', title: 'Model za bardzo przepuścił: ten przetarg nie powinien być do wpisania' },
    { value: 'too_strict', label: 'Za ostry', title: 'Model za bardzo odrzucił: ten przetarg powinien być do wpisania' },
];

const ITEM_OPTIONS: { value: ItemRating; label: string }[] = [
    { value: 'ok', label: 'Dobrze' },
    { value: 'wrong', label: 'To nie ta pozycja' },
    { value: 'wrong_qty', label: 'Zła ilość' },
];

interface MissingRow extends Omit<MissingItem, 'quantity'> {
    key: number;
    quantity: string;
}

const MAX_MISSING = 50;
const MAX_NOTE = 5000;
let nextKey = 1;
const emptyRow = (): MissingRow => ({ key: nextKey++, category: '', quantity: '', description: '' });
const rowIsBlank = (row: MissingRow): boolean => !row.category.trim() && !row.quantity.trim() && !row.description.trim();

const FEEDBACK_ERRORS = 'Nie udało się zapisać oceny';

/** Komunikat dla użytkownika: błędy walidacji i stanu przychodzą z serwera po polsku, reszta jest ogólna. */
const failureMessage = (failure: unknown): string => {
    const { code } = failure as { code?: string };
    return code === 'functions/invalid-argument' || code === 'functions/failed-precondition' ? (failure as Error).message : FEEDBACK_ERRORS;
};

/**
 * Ocena wyniku analizy przez człowieka (materiał do poprawiania kodu i promptu silnika): trafność werdyktu, ocena każdej
 * wykrytej pozycji, brakujące pozycje i notatka. Zapis idzie przez funkcję, która sama dołącza migawkę wyniku i wersje silnika.
 */
const AnalysisFeedback: React.FC<Props> = ({ docId, analysis, enabled }) => {
    const items = analysis.result?.items ?? [];
    const idPrefix = useId();
    const [loaded, setLoaded] = useState<'loading' | 'ready' | 'error'>(enabled ? 'loading' : 'ready');
    const [verdictRating, setVerdictRating] = useState<VerdictRating | null>(null);
    const [itemRatings, setItemRatings] = useState<Record<number, ItemRating>>({});
    const [missing, setMissing] = useState<MissingRow[]>([]);
    const [note, setNote] = useState('');
    const [previousRun, setPreviousRun] = useState(false);
    const [saved, setSaved] = useState<{ at: string | null } | null>(null);
    const [status, setStatus] = useState<{ kind: 'idle' | 'saving' | 'error' | 'ok'; text?: string }>({ kind: 'idle' });

    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        setLoaded('loading');
        getAnalysisFeedback(docId).then(
            (stored: StoredFeedback | null) => {
                if (cancelled) return;
                if (stored) {
                    // Oceny pozycji wskazują indeksy w wyniku, którego dotyczyły; po ponownej analizie mogłyby trafić w inne pozycje
                    const sameRun = Boolean(analysis.runId) && stored.runId === analysis.runId;
                    setPreviousRun(!sameRun);
                    setVerdictRating(stored.verdictRating);
                    setItemRatings(sameRun ? Object.fromEntries(stored.itemRatings.map(({ index, rating }) => [index, rating])) : {});
                    setMissing(stored.missing.map((entry) => ({ key: nextKey++, category: entry.category, quantity: entry.quantity === null ? '' : String(entry.quantity), description: entry.description })));
                    setNote(stored.note);
                    setSaved({ at: stored.updatedAt });
                }
                setLoaded('ready');
            },
            () => { if (!cancelled) setLoaded('error'); }
        );
        return () => { cancelled = true; };
        // Ocenę wczytujemy raz na przetarg i przebieg; późniejsze zmiany wyniku nie mogą nadpisać wpisywanego tekstu
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [docId, enabled, analysis.runId]);

    const touch = () => setStatus({ kind: 'idle' });

    const buildInput = (): FeedbackInput | string => {
        const rows = missing.filter((row) => !rowIsBlank(row));
        const parsed: MissingItem[] = [];
        for (const row of rows) {
            const category = row.category.trim();
            if (!category) return 'Przy brakującej pozycji podaj kategorię.';
            const quantity = row.quantity.trim() === '' ? null : Number(row.quantity);
            if (quantity !== null && (!Number.isFinite(quantity) || quantity < 0)) return 'Ilość brakującej pozycji musi być liczbą od zera.';
            parsed.push({ category, quantity, description: row.description.trim() });
        }
        const input: FeedbackInput = {
            verdictRating,
            itemRatings: Object.entries(itemRatings).map(([index, rating]) => ({ index: Number(index), rating })),
            missing: parsed,
            note: note.trim(),
        };
        if (!input.verdictRating && input.itemRatings.length === 0 && parsed.length === 0 && !input.note) return 'Zaznacz coś albo napisz notatkę.';
        return input;
    };

    const handleSave = async () => {
        const input = buildInput();
        if (typeof input === 'string') {
            setStatus({ kind: 'error', text: input });
            return;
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
    };

    const updateRow = (key: number, patch: Partial<MissingRow>) => {
        touch();
        setMissing((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    };

    const categoriesId = `${idPrefix}-categories`;
    const categories = Array.from(new Set(items.map((item) => item.category)));

    return (
        <section className={styles.feedback} aria-labelledby={`${idPrefix}-title`}>
            <h3 id={`${idPrefix}-title`}>Czy model ma rację?</h3>
            {!enabled ? (
                <p className={styles.muted}>Zaloguj się na konto z uprawnieniami, aby ocenić wynik.</p>
            ) : loaded === 'loading' ? (
                <p className={styles.muted}>Wczytuję Twoją ocenę…</p>
            ) : (
                <>
                    {loaded === 'error' && <p className={styles.warn} role="alert">Nie udało się wczytać Twojej wcześniejszej oceny. Zapis nadpisze ją, jeśli istnieje.</p>}
                    {previousRun && <p className={styles.warn}>Twoja zapisana ocena dotyczyła wcześniejszego wyniku analizy. Oceny pozycji nie zostały przeniesione.</p>}

                    <div className={styles.row} role="group" aria-label="Ocena werdyktu">
                        <span className={styles.label}>Werdykt:</span>
                        {VERDICT_OPTIONS.map((option) => (
                            <button
                                key={option.value}
                                type="button"
                                className={`${styles.choice} ${verdictRating === option.value ? styles.chosen : ''}`}
                                aria-pressed={verdictRating === option.value}
                                title={option.title}
                                onClick={() => { touch(); setVerdictRating(verdictRating === option.value ? null : option.value); }}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>

                    {items.length > 0 && (
                        <div className={styles.items} role="group" aria-label="Ocena wykrytych pozycji">
                            <span className={styles.label}>Wykryte pozycje:</span>
                            <ul>
                                {items.map((item, index) => (
                                    <li key={`${item.category}-${index}`}>
                                        <span className={styles.itemName}>
                                            {item.category}{item.name ? ` · ${item.name}` : ''} · {item.quantity ?? '—'} szt.{item.part ? ` · część ${item.part}` : ''}
                                        </span>
                                        <span className={styles.itemChoices}>
                                            {ITEM_OPTIONS.map((option) => (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    className={`${styles.choice} ${itemRatings[index] === option.value ? styles.chosen : ''}`}
                                                    aria-pressed={itemRatings[index] === option.value}
                                                    onClick={() => {
                                                        touch();
                                                        setItemRatings((current) => {
                                                            const next = { ...current };
                                                            if (current[index] === option.value) delete next[index];
                                                            else next[index] = option.value;
                                                            return next;
                                                        });
                                                    }}
                                                >
                                                    {option.label}
                                                </button>
                                            ))}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    <div className={styles.missing}>
                        <span className={styles.label}>Czego model nie wykrył:</span>
                        <datalist id={categoriesId}>{categories.map((category) => <option key={category} value={category} />)}</datalist>
                        {missing.map((row) => (
                            <div key={row.key} className={styles.missingRow}>
                                <input
                                    className={styles.input} list={categoriesId} placeholder="Kategoria" maxLength={60} aria-label="Kategoria brakującej pozycji"
                                    value={row.category} onChange={(event) => updateRow(row.key, { category: event.target.value })}
                                />
                                <input
                                    className={`${styles.input} ${styles.qty}`} type="number" min={0} placeholder="Ilość" aria-label="Ilość brakującej pozycji"
                                    value={row.quantity} onChange={(event) => updateRow(row.key, { quantity: event.target.value })}
                                />
                                <input
                                    className={`${styles.input} ${styles.desc}`} placeholder="Gdzie to jest w dokumentacji (opcjonalnie)" maxLength={500} aria-label="Opis brakującej pozycji"
                                    value={row.description} onChange={(event) => updateRow(row.key, { description: event.target.value })}
                                />
                                <button type="button" className={styles.remove} aria-label="Usuń brakującą pozycję" onClick={() => { touch(); setMissing((rows) => rows.filter((other) => other.key !== row.key)); }}>✕</button>
                            </div>
                        ))}
                        {missing.length < MAX_MISSING && (
                            <button type="button" className={styles.add} onClick={() => { touch(); setMissing((rows) => [...rows, emptyRow()]); }}>+ Dodaj brakującą pozycję</button>
                        )}
                    </div>

                    <label className={styles.noteLabel}>
                        <span className={styles.label}>Notatka (np. co zostało wykryte dobrze, a czego brakuje):</span>
                        <textarea
                            className={styles.note} rows={3} maxLength={MAX_NOTE} value={note}
                            onChange={(event) => { touch(); setNote(event.target.value); }}
                        />
                    </label>

                    <div className={styles.saveRow}>
                        <button type="button" className={styles.save} onClick={handleSave} disabled={status.kind === 'saving'}>
                            {status.kind === 'saving' ? 'Zapisuję…' : saved ? 'Zapisz zmiany' : 'Zapisz ocenę'}
                        </button>
                        {status.kind === 'error' && <span className={styles.warn} role="alert">{status.text}</span>}
                        {status.kind === 'ok' && <span className={styles.muted} role="status">{status.text}</span>}
                        {status.kind === 'idle' && saved && <span className={styles.muted}>Zapisana ocena{saved.at ? ` z ${new Date(saved.at).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span>}
                    </div>
                </>
            )}
        </section>
    );
};

export default AnalysisFeedback;
