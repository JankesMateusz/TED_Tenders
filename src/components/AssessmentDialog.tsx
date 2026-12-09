import React, { useEffect, useRef, useState } from 'react';
import { Tender } from '../types/Tender';
import { Analysis, AnalysisItem } from '../types/Analysis';
import { useAnalysis } from '../hooks/useAnalysis';
import { FeedbackController, useAnalysisFeedback } from '../hooks/useAnalysisFeedback';
import { useAuth } from '../context/AuthContext';
import { useUserPreferences } from '../context/UserPreferencesContext';
import { analysisBadge } from '../utils/analysis';
import {
    confidenceLabel, coverageNotes, EXCLUDED_REASONS, fileUrl, itemFlags, itemsForReport, statusIndexFromKey
} from '../utils/analysisDetails';
import { formatCheckTime, platformName } from '../utils/docsCheck';
import { getSourceConfig } from '../utils/tenderSources';
import { statusAuthorCaption, STATUS_CONFIG, TENDER_STATUSES } from '../utils/tenderStatus';
import { analyzeTender } from '../utils/tendersApi';
import { copyToClipboard } from './CopyMenu';
import AnalysisFeedback, { ItemRatingButtons } from './AnalysisFeedback';
import ExternalIcon from './ExternalIcon';
import Icon from './Icon';
import StatusIcon from './StatusIcon';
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

const CONFIDENCE_LEVEL: Record<string, number> = { WYSOKA: 3, SREDNIA: 2, 'ŚREDNIA': 2, NISKA: 1 };

/** Pewność jako trzy kropki; słowny odpowiednik zostaje w tekście dla czytników ekranu. Nieznana wartość idzie jako tekst. */
const Confidence: React.FC<{ value: string | null }> = ({ value }) => {
    const level = value ? CONFIDENCE_LEVEL[value.toUpperCase()] : undefined;
    if (!level) return <>{confidenceLabel(value)}</>;
    return (
        <span className={styles.dots} title={confidenceLabel(value)}>
            {[1, 2, 3].map((dot) => <i key={dot} className={dot <= level ? styles.dotOn : undefined} aria-hidden="true" />)}
            <span className={styles.sr}>{confidenceLabel(value)}</span>
        </span>
    );
};

const itemLabel = (item: AnalysisItem): string => [item.category, item.name].filter(Boolean).join(' ');

/** Lewa kolumna: werdykt systemu (informacja, linia przerywana) z powodami i danymi oceny. */
const VerdictBlock: React.FC<{ analysis: Analysis }> = ({ analysis }) => {
    const result = analysis.result;
    if (!result) return null;
    const documents = analysis.documents;
    const fileCount = documents?.files.length ?? 0;
    return (
        <section aria-label="Werdykt">
            <span className={`${styles.verdict} ${VERDICT_CLASS[result.verdict]}`}>{result.verdict}</span>
            {result.reasons.length > 0 && (
                <ul className={styles.reasons}>{result.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            )}
            <p className={styles.railMeta}>
                {result.procedureType && <>Rodzaj: {result.procedureType.toLowerCase()}<br /></>}
                {result.acquisitionForm && <>Forma nabycia: {result.acquisitionForm.toLowerCase()}<br /></>}
                {analysis.finishedAt && <>Ocena {when(analysis.finishedAt)}</>}
                {analysis.requestedByEmail && <> · zlecił {analysis.requestedByEmail}</>}
                {documents?.platform && (
                    <>
                        <br />Dokumenty: <SourceLink url={documents.sourceUrl}>{platformName({ platform: documents.platform, sourceUrl: documents.sourceUrl ?? undefined })}{fileCount > 0 && ` (${fileCount})`}</SourceLink>
                    </>
                )}
            </p>
        </section>
    );
};

const ItemsTable: React.FC<{ analysis: Analysis; feedback: FeedbackController | null }> = ({ analysis, feedback }) => {
    const result = analysis.result;
    if (!result) return null;
    return (
        <section>
            <h3 className={styles.sectionTitle}>Wykryty sprzęt <span className={styles.count}>{result.items.length}</span></h3>
            {result.items.length === 0 ? (
                <p className={styles.muted}>Nie wykryto pozycji z interesujących kategorii.</p>
            ) : (
                <div className={styles.tableScroll}>
                    <table className={`${styles.table} ${styles.items}`}>
                        <thead>
                            <tr>
                                <th>Kategoria</th><th>Pozycja</th><th className={styles.numHead}>Ilość</th><th className={styles.numHead}>Próg</th><th>Pewność</th>
                                {feedback && <th>Ocena</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {result.items.map((item, index) => {
                                const flags = [...(item.part ? [`część ${item.part}`] : []), ...itemFlags(item)];
                                return (
                                    <tr key={`${item.category}-${index}`}>
                                        <td className={styles.category}>{item.category}</td>
                                        <td>
                                            {item.name ?? '—'}
                                            {flags.length > 0 && <span className={styles.flags}> · {flags.join(' · ')}</span>}
                                            {item.quote && <q className={styles.quote}>{item.quote}</q>}
                                            {item.sourceFile && (
                                                <span className={styles.source}>
                                                    <SourceLink url={fileUrl(analysis, item.sourceFile)}>{item.sourceFile}</SourceLink>
                                                    {item.location && ` · ${item.location}`}
                                                </span>
                                            )}
                                        </td>
                                        <td className={styles.num} data-label="Ilość"><b>{item.quantity ?? '—'}</b></td>
                                        <td className={styles.num} data-label="Próg">{item.threshold ?? '—'}</td>
                                        <td data-label="Pewność"><Confidence value={item.confidence} /></td>
                                        {feedback && <td><ItemRatingButtons controller={feedback} index={index} itemLabel={itemLabel(item)} /></td>}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
};

const Evidence: React.FC<{ analysis: Analysis; feedback: FeedbackController | null }> = ({ analysis, feedback }) => {
    const result = analysis.result;
    if (!result) return null;
    const notes = coverageNotes(result);
    return (
        <>
            <ItemsTable analysis={analysis} feedback={feedback} />

            {notes.length > 0 && (
                <section>
                    <h3 className={styles.sectionTitle}>Ostrzeżenia i pokrycie <span className={styles.count}>{notes.length}</span></h3>
                    <ul className={styles.notes}>
                        {notes.map((note) => <li key={note}><Icon name="alert" />{note}</li>)}
                    </ul>
                </section>
            )}

            <section>
                <h3 className={styles.sectionTitle}>Przeczytane i pominięte pliki <span className={styles.count}>{result.files.length}</span></h3>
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
            return <p className={styles.notice} role="status"><Icon name="clock" /> Analiza trwa. Wynik pojawi się tutaj sam.</p>;
        case 'waiting_documents':
            return (
                <p className={styles.notice} role="status">
                    <Icon name="clock" /> Czekam, aż zamawiający opublikuje komplet dokumentów
                    {analysis.waiting?.nextCheckAt && <> (następne sprawdzenie {formatCheckTime(analysis.waiting.nextCheckAt)})</>}.
                    Analiza ruszy sama.
                </p>
            );
        default: {
            const source = analysis.documents?.sourceUrl;
            return (
                <p className={styles.notice}>
                    <Icon name="alert" /> {analysis.error?.message ?? analysisBadge(tender)?.title ?? 'Analiza się nie powiodła.'}
                    {source && <> <a href={source} target="_blank" rel="noopener noreferrer">Otwórz stronę postępowania <ExternalIcon /></a></>}
                </p>
            );
        }
    }
};

/**
 * Okno szczegółów oceny przetargu: po lewej werdykt systemu, decyzja człowieka (status) i ocena modelu, po prawej materiał
 * dowodowy (pozycje z cytatami, ostrzeżenia, pliki z linkami do oryginałów). Wynik jest podpowiedzią, status ustawia
 * człowiek (D7). `<dialog>` daje pułapkę fokusu, Esc i powrót fokusu na element, który otworzył okno.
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
    const canRate = isRealAccount && Boolean(role);
    const rateable = Boolean(analysis?.result && analysis.status === 'done');
    // Ocenę wczytujemy tylko dla zakończonej analizy (inaczej nie ma czego oceniać)
    const feedback = useAnalysisFeedback(tender.id, analysis, canRate && rateable);
    const copy = analysis?.result ? itemsForReport(analysis.result.items) : null;
    const source = getSourceConfig(tender.source);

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
                <div className={styles.headerMain}>
                    <span className={styles.sourceBadge} style={{ backgroundColor: source.backgroundColor, color: source.color }}>{source.label}</span>
                    <h2 id="assessment-title" className={styles.tenderTitle}>
                        <span className={styles.sr}>Ocena przetargu: </span>{tender.title}
                    </h2>
                    <p className={styles.meta}>
                        {[tender.buyerName, tender.buyerCity, tender.publicationNumber].filter(Boolean).map((part, index) => (
                            <React.Fragment key={index}>{index > 0 && ' · '}{index === 0 ? <b>{part}</b> : part}</React.Fragment>
                        ))}
                    </p>
                </div>
                <button type="button" className={styles.close} onClick={() => dialogRef.current?.close()} aria-label="Zamknij"><Icon name="x" size={20} /></button>
            </header>

            <div className={styles.split}>
                <aside className={styles.rail} aria-label="Werdykt i decyzja">
                    {analysis?.result && <VerdictBlock analysis={analysis} />}

                    <section className={styles.block} aria-labelledby="assessment-status">
                        <h3 id="assessment-status" className={styles.blockTitle}>Twoja decyzja</h3>
                        <div className={styles.statusGrid} role="group" aria-label="Status przetargu">
                            {TENDER_STATUSES.map((status, index) => (
                                <button
                                    key={status}
                                    type="button"
                                    className={styles.statusButton}
                                    style={{ '--status-color': STATUS_CONFIG[status].color } as React.CSSProperties}
                                    aria-pressed={tender.status === status}
                                    disabled={!canAct}
                                    onClick={() => toggleStatus(tender, status)}
                                    title={`${STATUS_CONFIG[status].label} (klawisz ${index + 1})`}
                                >
                                    <span className={styles.dot} aria-hidden="true" />
                                    <StatusIcon status={status} />
                                    {STATUS_CONFIG[status].label}
                                </button>
                            ))}
                        </div>
                        {tender.status && <p className={styles.railMeta}>Ustawił {statusAuthorCaption(tender.statusByEmail, tender.statusAt)}</p>}
                    </section>

                    {rateable && analysis?.result && (
                        <AnalysisFeedback controller={feedback} categories={Array.from(new Set(analysis.result.items.map((item) => item.category)))} />
                    )}
                </aside>

                <div className={styles.evidence}>
                    {analysis?.stale && (
                        <div className={styles.banner}>
                            <p>
                                <Icon name="alert" /> Dokumentacja zmieniła się po ocenie
                                {analysis.stale.changedFiles.length > 0 && <>: {analysis.stale.changedFiles.map((name) => `„${name}"`).join(', ')}</>}.
                            </p>
                            {canAct && isRealAccount && <button type="button" onClick={handleReanalyze} disabled={busy}>Analizuj ponownie</button>}
                        </div>
                    )}
                    {analysis?.documentsMaybeIncomplete && (
                        <div className={styles.banner}><p><Icon name="alert" /> Analizę uruchomiono, zanim zamawiający mógł dodać wszystkie pliki. Dokumentacja mogła być niepełna.</p></div>
                    )}
                    {analysis?.result
                        ? <Evidence analysis={analysis} feedback={rateable && canRate ? feedback : null} />
                        : <Pending tender={tender} analysis={analysis} loading={loading} error={error} />}
                </div>
            </div>

            <footer className={styles.footer}>
                <div className={styles.footerRow}>
                    <a className={styles.linkButton} href={tender.link} target="_blank" rel="noopener noreferrer">Zobacz ogłoszenie <ExternalIcon /></a>
                    <div className={styles.actions}>
                        {message && <span className={styles.message} role="status">{message}</span>}
                        {copy && <button type="button" onClick={handleCopy}><Icon name="copy" />Kopiuj pozycje</button>}
                        {canAct && analysis && ['done', 'failed', 'needs_manual'].includes(analysis.status) && (
                            <button type="button" onClick={handleReanalyze} disabled={busy || !isRealAccount} title={isRealAccount ? undefined : 'Zaloguj się, aby uruchomić analizę'}>
                                <Icon name="refresh" />Analizuj ponownie
                            </button>
                        )}
                        <button type="button" onClick={() => dialogRef.current?.close()}>Zamknij</button>
                    </div>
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
