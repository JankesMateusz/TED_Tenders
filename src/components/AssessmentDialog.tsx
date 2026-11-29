import React, { useEffect, useRef, useState } from 'react';
import { Tender } from '../types/Tender';
import { Analysis } from '../types/Analysis';
import { useAnalysis } from '../hooks/useAnalysis';
import { useAuth } from '../context/AuthContext';
import { useUserPreferences } from '../context/UserPreferencesContext';
import { analysisBadge } from '../utils/analysis';
import {
    confidenceLabel, coverageNotes, EXCLUDED_REASONS, fileUrl, itemFlags, itemsForReport, statusIndexFromKey
} from '../utils/analysisDetails';
import { formatCheckTime, platformName } from '../utils/docsCheck';
import { STATUS_CONFIG, TENDER_STATUSES } from '../utils/tenderStatus';
import { analyzeTender } from '../utils/tendersApi';
import { copyToClipboard } from './CopyMenu';
import ExternalIcon from './ExternalIcon';
import AnalysisFeedback from './AnalysisFeedback';
import styles from './AssessmentDialog.module.css';

type Props = {
    tender: Tender;
    /** False, gdy przetargu nie ma już w bazie wspólnej: status i ponowna analiza są wtedy niedostępne. */
    canAct: boolean;
    onClose: () => void;
};

const VERDICT_CLASS = { 'WPISAĆ': styles.verdictEnter, 'SPRAWDŹ': styles.verdictCheck, 'ODPUŚCIĆ': styles.verdictSkip } as const;

const when = (date: Date | undefined): string => (date ? formatCheckTime(date) : '');

/** Link do oryginału na platformie (pliki nie są u nas przechowywane, więc to jedyny sposób na sprawdzenie cytatu u źródła). */
const SourceLink: React.FC<{ url: string | null; children: React.ReactNode }> = ({ url, children }) =>
    url ? <a href={url} target="_blank" rel="noopener noreferrer">{children} <ExternalIcon /></a> : <>{children}</>;

const Result: React.FC<{ analysis: Analysis }> = ({ analysis }) => {
    const result = analysis.result;
    if (!result) return null;
    const notes = coverageNotes(result);
    return (
        <>
            <section className={styles.verdictBox}>
                <div className={`${styles.verdict} ${VERDICT_CLASS[result.verdict]}`}>◆ {result.verdict}</div>
                {result.reasons.length > 0 && (
                    <ul className={styles.reasons}>{result.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                )}
                {(result.procedureType || result.acquisitionForm) && (
                    <p className={styles.muted}>
                        {result.procedureType && <>Rodzaj: {result.procedureType.toLowerCase()}</>}
                        {result.procedureType && result.acquisitionForm && ' · '}
                        {result.acquisitionForm && <>Forma nabycia: {result.acquisitionForm.toLowerCase()}</>}
                    </p>
                )}
            </section>

            <section>
                <h3>Wykryty sprzęt</h3>
                {result.items.length === 0 ? (
                    <p className={styles.muted}>Nie wykryto pozycji z interesujących kategorii.</p>
                ) : (
                    <div className={styles.tableScroll}>
                        <table className={styles.table}>
                            <thead>
                                <tr><th>Kategoria</th><th>Pozycja</th><th>Ilość</th><th>Część</th><th>Próg</th><th>Pewność</th><th>Cytat / źródło</th></tr>
                            </thead>
                            <tbody>
                                {result.items.map((item, index) => (
                                    <tr key={`${item.category}-${index}`}>
                                        <td>{item.category}</td>
                                        <td>
                                            {item.name ?? '—'}
                                            {itemFlags(item).length > 0 && <div className={styles.flags}>{itemFlags(item).join(' · ')}</div>}
                                        </td>
                                        <td>{item.quantity ?? '—'}</td>
                                        <td>{item.part ?? '—'}</td>
                                        <td>{item.threshold ?? '—'}</td>
                                        <td>{confidenceLabel(item.confidence)}</td>
                                        <td className={styles.quote}>
                                            {item.quote && <q>{item.quote}</q>}
                                            {item.sourceFile && (
                                                <div className={styles.source}>
                                                    <SourceLink url={fileUrl(analysis, item.sourceFile)}>{item.sourceFile}</SourceLink>
                                                    {item.location && ` · ${item.location}`}
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <section>
                <h3>Przeczytane i pominięte pliki ({result.files.length})</h3>
                <div className={styles.tableScroll}>
                    <table className={styles.table}>
                        <thead><tr><th>Plik</th><th>Rola</th><th>Status</th><th>Uwagi</th></tr></thead>
                        <tbody>
                            {result.files.map((file) => (
                                <tr key={file.name}>
                                    <td><SourceLink url={fileUrl(analysis, file.name)}>{file.name}</SourceLink></td>
                                    <td>{file.role ?? '—'}</td>
                                    <td>{file.status ?? '—'}</td>
                                    <td>{[file.ocr ? 'OCR' : null, file.note].filter(Boolean).join(', ')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {(analysis.documents?.excluded.length ?? 0) > 0 && (
                    <p className={styles.muted}>
                        Wykluczone przez platformę: {analysis.documents!.excluded.map((file) => `„${file.name}" (${EXCLUDED_REASONS[file.reason] ?? file.reason})`).join(', ')}
                    </p>
                )}
            </section>

            {notes.length > 0 && (
                <section>
                    <h3>Ostrzeżenia i pokrycie</h3>
                    <ul className={styles.notes}>{notes.map((note) => <li key={note}>⚠ {note}</li>)}</ul>
                </section>
            )}
        </>
    );
};

/** Treść okna, gdy nie ma jeszcze wyniku: wczytywanie, trwająca analiza, czekanie albo powód, dla którego go nie będzie. */
const Pending: React.FC<{ tender: Tender; analysis: Analysis | undefined; loading: boolean; error: boolean }> = ({ tender, analysis, loading, error }) => {
    if (error) return <p className={styles.notice}>Nie udało się wczytać oceny.</p>;
    if (loading) return <p className={styles.muted}>Wczytuję ocenę…</p>;
    if (!analysis) return <p className={styles.notice}>Ten przetarg nie ma oceny (mogła wygasnąć razem z przetargiem).</p>;
    switch (analysis.status) {
        case 'queued':
        case 'resolving':
        case 'analyzing':
            return <p className={styles.notice} role="status">⏳ Analiza trwa. Wynik pojawi się tutaj sam.</p>;
        case 'waiting_documents':
            return (
                <p className={styles.notice} role="status">
                    ⏳ Czekam, aż zamawiający opublikuje komplet dokumentów
                    {analysis.waiting?.nextCheckAt && <> (następne sprawdzenie {formatCheckTime(analysis.waiting.nextCheckAt)})</>}.
                    Analiza ruszy sama.
                </p>
            );
        default: {
            const source = analysis.documents?.sourceUrl;
            return (
                <p className={styles.notice}>
                    ⚠ {analysis.error?.message ?? analysisBadge(tender)?.title ?? 'Analiza się nie powiodła.'}
                    {source && <> <a href={source} target="_blank" rel="noopener noreferrer">Otwórz stronę postępowania <ExternalIcon /></a></>}
                </p>
            );
        }
    }
};

/**
 * Okno szczegółów oceny przetargu (plan 12.3): werdykt z powodami, wykryty sprzęt z cytatami, pliki z linkami do oryginałów,
 * ostrzeżenia, a w stopce ręczny status. Wynik jest podpowiedzią, status ustawia człowiek (D7).
 * `<dialog>` daje pułapkę fokusu, Esc i powrót fokusu na element, który otworzył okno.
 */
const AssessmentDialog: React.FC<Props> = ({ tender, canAct, onClose }) => {
    const { user, role } = useAuth();
    const { toggleStatus } = useUserPreferences();
    const { loading, analysis, error } = useAnalysis(tender.id);
    const dialogRef = useRef<HTMLDialogElement>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (!dialog.open) dialog.showModal();
        dialog.addEventListener('close', onClose);
        return () => dialog.removeEventListener('close', onClose);
    }, [onClose]);

    const isRealAccount = Boolean(user && !user.isAnonymous);
    const documents = analysis?.documents;
    const fileCount = documents?.files.length ?? 0;
    const copy = analysis?.result ? itemsForReport(analysis.result.items) : null;

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
        // Skróty listy (J/K, S, 0 ...) nie mogą działać pod oknem; zostają tylko Esc (obsługuje <dialog>) i 1-4 jak na karcie
        if (event.key === 'Escape' || event.ctrlKey || event.metaKey || event.altKey) return;
        event.stopPropagation();
        const index = statusIndexFromKey(event.key);
        if (index !== null && canAct && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
            event.preventDefault();
            toggleStatus(tender, TENDER_STATUSES[index]);
        }
    };

    const handleCopy = async () => {
        if (!copy) return;
        try {
            await copyToClipboard({ key: 'items', label: 'Pozycje', value: copy.text, html: copy.html });
            setMessage('Skopiowano pozycje');
        } catch {
            setMessage('Nie udało się skopiować');
        }
    };

    const handleReanalyze = async () => {
        setBusy(true);
        setMessage(null);
        try {
            const result = await analyzeTender(tender.id, { force: true });
            if (result.state === 'already-running') setMessage('Analiza już trwa');
        } catch (failure) {
            const code = (failure as { code?: string }).code;
            setMessage(code?.startsWith('functions/') ? (failure as Error).message : 'Nie udało się uruchomić analizy');
        } finally {
            setBusy(false);
        }
    };

    return (
        <dialog
            ref={dialogRef}
            className={styles.dialog}
            data-tender-card=""
            aria-labelledby="assessment-title"
            onKeyDown={handleKeyDown}
            onClick={(event) => {
                event.stopPropagation();
                if (event.target === dialogRef.current) dialogRef.current.close(); // klik w tło
            }}
        >
            <header className={styles.header}>
                <div>
                    <h2 id="assessment-title" className={styles.heading}>Ocena przetargu</h2>
                    <p className={styles.tenderTitle}>{tender.title}</p>
                    <p className={styles.muted}>{[tender.buyerName, tender.buyerCity, tender.publicationNumber].filter(Boolean).join(' · ')}</p>
                    {analysis && (
                        <p className={styles.muted}>
                            {analysis.finishedAt && <>Ocena {when(analysis.finishedAt)}</>}
                            {analysis.requestedByEmail && <> · zlecił {analysis.requestedByEmail}</>}
                            {documents?.platform && (
                                <> · dokumenty: <SourceLink url={documents.sourceUrl}>{platformName({ platform: documents.platform, sourceUrl: documents.sourceUrl ?? undefined })}{fileCount > 0 && ` (${fileCount})`}</SourceLink></>
                            )}
                        </p>
                    )}
                </div>
                <button type="button" className={styles.close} onClick={() => dialogRef.current?.close()} aria-label="Zamknij">✕</button>
            </header>

            <div className={styles.body}>
                {analysis?.stale && (
                    <div className={styles.banner}>
                        ⚠ Dokumentacja zmieniła się po ocenie
                        {analysis.stale.changedFiles.length > 0 && <>: {analysis.stale.changedFiles.map((name) => `„${name}"`).join(', ')}</>}.
                        {canAct && isRealAccount && <button type="button" onClick={handleReanalyze} disabled={busy}>Analizuj ponownie</button>}
                    </div>
                )}
                {analysis?.documentsMaybeIncomplete && (
                    <div className={styles.banner}>⚠ Analizę uruchomiono, zanim zamawiający mógł dodać wszystkie pliki. Dokumentacja mogła być niepełna.</div>
                )}
                {analysis?.result ? <Result analysis={analysis} /> : <Pending tender={tender} analysis={analysis} loading={loading} error={error} />}
                {analysis?.result && analysis.status === 'done' && (
                    <AnalysisFeedback docId={tender.id} analysis={analysis} enabled={isRealAccount && Boolean(role)} />
                )}
            </div>

            <footer className={styles.footer}>
                <div className={styles.statusRow} role="group" aria-label="Status przetargu">
                    <span className={styles.muted}>Status:</span>
                    {TENDER_STATUSES.map((status, index) => (
                        <button
                            key={status}
                            type="button"
                            className={`${styles.statusButton} ${tender.status === status ? styles.statusActive : ''}`}
                            style={{ '--status-color': STATUS_CONFIG[status].color } as React.CSSProperties}
                            aria-pressed={tender.status === status}
                            disabled={!canAct}
                            onClick={() => toggleStatus(tender, status)}
                            title={`${STATUS_CONFIG[status].label} (klawisz ${index + 1})`}
                        >
                            {STATUS_CONFIG[status].icon} {STATUS_CONFIG[status].label}
                        </button>
                    ))}
                </div>
                <div className={styles.actions}>
                    {message && <span className={styles.muted} role="status">{message}</span>}
                    {copy && <button type="button" onClick={handleCopy}>Kopiuj pozycje</button>}
                    {canAct && analysis && ['done', 'failed', 'needs_manual'].includes(analysis.status) && (
                        <button type="button" onClick={handleReanalyze} disabled={busy || !isRealAccount} title={isRealAccount ? undefined : 'Zaloguj się, aby uruchomić analizę'}>
                            Analizuj ponownie
                        </button>
                    )}
                    <button type="button" onClick={() => dialogRef.current?.close()}>Zamknij</button>
                </div>
                {role === 'admin' && analysis?.engine && (
                    <p className={styles.admin}>
                        silnik {analysis.engine.engineVersion ?? '?'} · prompt {analysis.engine.promptVersion ?? '?'} · {analysis.engine.model ?? '?'}
                        {analysis.usage && <> · {analysis.usage.costUsd.toFixed(3)} USD · {analysis.usage.seconds.toFixed(1)} s</>}
                    </p>
                )}
            </footer>
        </dialog>
    );
};

export default AssessmentDialog;
