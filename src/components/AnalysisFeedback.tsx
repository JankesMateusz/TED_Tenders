import React, { useId } from 'react';
import { ItemRating, VerdictRating } from '../types/AnalysisFeedback';
import { FeedbackController, MAX_MISSING, MAX_NOTE } from '../hooks/useAnalysisFeedback';
import Icon, { IconName } from './Icon';
import styles from './AnalysisFeedback.module.css';

const VERDICT_OPTIONS: { value: VerdictRating; label: string; title: string }[] = [
    { value: 'ok', label: 'Trafny', title: 'Werdykt modelu jest właściwy' },
    { value: 'too_lenient', label: 'Za łagodny', title: 'Model za bardzo przepuścił: ten przetarg nie powinien być do wpisania' },
    { value: 'too_strict', label: 'Za ostry', title: 'Model za bardzo odrzucił: ten przetarg powinien być do wpisania' },
];

const ITEM_OPTIONS: { value: ItemRating; label: string; icon: IconName }[] = [
    { value: 'ok', label: 'Dobrze', icon: 'check' },
    { value: 'wrong', label: 'To nie ta pozycja', icon: 'x' },
    { value: 'wrong_qty', label: 'Zła ilość', icon: 'hash' },
];

/** Ocena jednej wykrytej pozycji (przyciski w wierszu tabeli); stan jest wspólny z panelem oceny. */
export const ItemRatingButtons: React.FC<{ controller: FeedbackController; index: number; itemLabel: string }> = ({ controller, index, itemLabel }) => (
    <div className={styles.rate} role="group" aria-label={`Ocena pozycji: ${itemLabel}`}>
        {ITEM_OPTIONS.map((option) => (
            <button
                key={option.value}
                type="button"
                className={styles.rateButton}
                aria-pressed={controller.itemRatings[index] === option.value}
                aria-label={option.label}
                title={option.label}
                disabled={controller.loaded === 'loading'}
                onClick={() => controller.toggleItemRating(index, option.value)}
            >
                <Icon name={option.icon} />
            </button>
        ))}
    </div>
);

type PanelProps = {
    controller: FeedbackController;
    /** Kategorie wykrytych pozycji: podpowiedzi przy dodawaniu brakującej pozycji. */
    categories: string[];
};

/**
 * Panel „Czy model ma rację?” w lewej kolumnie okna oceny: werdykt, brakujące pozycje, notatka i zapis.
 * Oceny pojedynczych pozycji leżą w tabeli (`ItemRatingButtons`) i dzielą stan z tym panelem.
 */
const AnalysisFeedback: React.FC<PanelProps> = ({ controller, categories }) => {
    const idPrefix = useId();
    const { enabled, loaded, status, saved } = controller;
    const categoriesId = `${idPrefix}-categories`;

    return (
        <section className={styles.feedback} aria-labelledby={`${idPrefix}-title`}>
            <h3 id={`${idPrefix}-title`} className={styles.title}>Czy model ma rację?</h3>
            {!enabled ? (
                <p className={styles.muted}>Zaloguj się na konto z uprawnieniami, aby ocenić wynik.</p>
            ) : loaded === 'loading' ? (
                <p className={styles.muted}>Wczytuję Twoją ocenę…</p>
            ) : (
                <>
                    {loaded === 'error' && <p className={styles.warn} role="alert">Nie udało się wczytać Twojej wcześniejszej oceny. Zapis nadpisze ją, jeśli istnieje.</p>}
                    {controller.previousRun && <p className={styles.warn}>Twoja zapisana ocena dotyczyła wcześniejszego wyniku analizy. Oceny pozycji nie zostały przeniesione.</p>}

                    <div className={styles.seg} role="group" aria-label="Ocena werdyktu">
                        {VERDICT_OPTIONS.map((option) => (
                            <button
                                key={option.value}
                                type="button"
                                className={styles.segButton}
                                aria-pressed={controller.verdictRating === option.value}
                                title={option.title}
                                onClick={() => controller.toggleVerdictRating(option.value)}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>
                    <p className={styles.hint}>Pozycje oceniasz w tabeli po prawej.</p>

                    {controller.missing.length > 0 && (
                        <div className={styles.missing}>
                            <span className={styles.label}>Czego model nie wykrył:</span>
                            <datalist id={categoriesId}>{categories.map((category) => <option key={category} value={category} />)}</datalist>
                            {controller.missing.map((row) => (
                                <div key={row.key} className={styles.missingRow}>
                                    <input
                                        className={styles.input} list={categoriesId} placeholder="Kategoria" maxLength={60} aria-label="Kategoria brakującej pozycji"
                                        value={row.category} onChange={(event) => controller.updateMissing(row.key, { category: event.target.value })}
                                    />
                                    <input
                                        className={`${styles.input} ${styles.qty}`} type="number" min={0} placeholder="Ilość" aria-label="Ilość brakującej pozycji"
                                        value={row.quantity} onChange={(event) => controller.updateMissing(row.key, { quantity: event.target.value })}
                                    />
                                    <button type="button" className={styles.remove} aria-label="Usuń brakującą pozycję" onClick={() => controller.removeMissing(row.key)}>
                                        <Icon name="x" />
                                    </button>
                                    <input
                                        className={`${styles.input} ${styles.desc}`} placeholder="Gdzie to jest w dokumentacji (opcjonalnie)" maxLength={500} aria-label="Opis brakującej pozycji"
                                        value={row.description} onChange={(event) => controller.updateMissing(row.key, { description: event.target.value })}
                                    />
                                </div>
                            ))}
                        </div>
                    )}

                    <label className={styles.noteLabel}>
                        <span className={styles.sr}>Notatka</span>
                        <textarea
                            className={styles.note} rows={3} maxLength={MAX_NOTE} value={controller.note} placeholder="Co wykryto dobrze, a czego brakuje?"
                            onChange={(event) => controller.setNote(event.target.value)}
                        />
                    </label>

                    <div className={styles.buttons}>
                        <button type="button" className={styles.save} onClick={controller.save} disabled={status.kind === 'saving'}>
                            {status.kind === 'saving' ? 'Zapisuję…' : saved ? 'Zapisz zmiany' : 'Zapisz ocenę'}
                        </button>
                        <button type="button" className={styles.add} onClick={controller.addMissing} disabled={controller.missing.length >= MAX_MISSING}>+ Brakująca pozycja</button>
                    </div>
                    <div className={styles.statusLine}>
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
