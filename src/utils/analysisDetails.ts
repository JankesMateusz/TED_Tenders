import { Analysis, AnalysisCoverage, AnalysisItem, AnalysisResult } from '../types/Analysis';
import { isAnalysisStatus, isVerdict } from './analysis';

/** Maksymalnie tyle pozycji z listy w jednej uwadze o pokryciu; reszta jest zliczona. */
const SHOWN = 3;

const date = (value: any): Date | undefined => (value && typeof value.toDate === 'function' ? value.toDate() : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' ? value : null);

const itemFromDoc = (item: any): AnalysisItem => ({
    category: String(item?.category ?? ''),
    name: textOrNull(item?.name),
    quantity: numberOrNull(item?.quantity),
    part: textOrNull(item?.part),
    threshold: numberOrNull(item?.threshold),
    bundled: item?.bundled === true,
    option: item?.option === true,
    quantityConflict: item?.quantityConflict === true,
    sourceFile: textOrNull(item?.sourceFile),
    quote: textOrNull(item?.quote),
    location: textOrNull(item?.location),
    confidence: textOrNull(item?.confidence)
});

const coverageFromDoc = (coverage: any): AnalysisCoverage => ({
    unreadable: strings(coverage?.unreadable),
    partial: strings(coverage?.partial),
    skippedByName: strings(coverage?.skippedByName),
    archiveProblems: strings(coverage?.archiveProblems),
    truncated: strings(coverage?.truncated),
    keywordHits: strings(coverage?.keywordHits),
    missingInputs: strings(coverage?.missingInputs)
});

const resultFromDoc = (result: any): AnalysisResult | undefined => {
    if (!result || !isVerdict(result.verdict)) return undefined;
    return {
        verdict: result.verdict,
        reasons: strings(result.reasons),
        procedureType: textOrNull(result.procedureType),
        acquisitionForm: textOrNull(result.acquisitionForm),
        items: Array.isArray(result.items) ? result.items.map(itemFromDoc) : [],
        files: Array.isArray(result.files)
            ? result.files.map((file: any) => ({
                name: String(file?.name ?? ''),
                role: textOrNull(file?.role),
                status: textOrNull(file?.status),
                note: textOrNull(file?.note),
                ocr: file?.ocr === true
            }))
            : [],
        warnings: strings(result.warnings),
        coverage: coverageFromDoc(result.coverage)
    };
};

/** Dokument `analyses/{docId}` jako model interfejsu; nieznany stan oznacza brak danych. */
export const analysisFromDoc = (data: Record<string, any> | undefined): Analysis | undefined => {
    if (!data || !isAnalysisStatus(data.status)) return undefined;
    const documents = data.documents;
    return {
        status: data.status,
        runId: textOrNull(data.runId) ?? undefined,
        requestedByEmail: textOrNull(data.requestedByEmail) ?? undefined,
        requestedAt: date(data.requestedAt),
        finishedAt: date(data.finishedAt),
        error: data.error && typeof data.error.code === 'string' ? { code: data.error.code, message: String(data.error.message ?? '') } : undefined,
        waiting: data.waiting ? { reason: String(data.waiting.reason ?? ''), nextCheckAt: date(data.waiting.nextCheckAt) } : undefined,
        documentsMaybeIncomplete: data.documentsMaybeIncomplete === true,
        stale: data.stale ? { detectedAt: date(data.stale.detectedAt), changedFiles: strings(data.stale.changedFiles) } : undefined,
        documents: documents
            ? {
                platform: textOrNull(documents.platform),
                sourceUrl: textOrNull(documents.sourceUrl),
                files: Array.isArray(documents.files)
                    ? documents.files.map((file: any) => ({ path: String(file?.path ?? ''), url: textOrNull(file?.url), status: String(file?.status ?? '') }))
                    : [],
                excluded: Array.isArray(documents.excluded)
                    ? documents.excluded.map((file: any) => ({ name: String(file?.name ?? ''), reason: String(file?.reason ?? '') }))
                    : []
            }
            : undefined,
        result: resultFromDoc(data.result),
        engine: data.engine
            ? { engineVersion: textOrNull(data.engine.engineVersion), promptVersion: textOrNull(data.engine.promptVersion), model: textOrNull(data.engine.model) }
            : undefined,
        usage: data.usage ? { costUsd: numberOrNull(data.usage.costUsd) ?? 0, seconds: numberOrNull(data.usage.seconds) ?? 0 } : undefined
    };
};

/** Pozycja poniżej progu (silnik ją pokazuje, ale nie liczy do werdyktu). Bez ilości albo progu nie rozstrzygamy. */
export const isBelowThreshold = (item: AnalysisItem): boolean =>
    item.quantity !== null && item.threshold !== null && item.quantity < item.threshold;

/** Oznaczenia pozycji w tabeli: opcja, w zestawie, rozbieżne ilości, poniżej progu. */
export const itemFlags = (item: AnalysisItem): string[] => [
    ...(item.option ? ['opcja'] : []),
    ...(item.bundled ? ['w zestawie'] : []),
    ...(item.quantityConflict ? ['rozbieżne ilości'] : []),
    ...(isBelowThreshold(item) ? ['poniżej progu'] : [])
];

export const CONFIDENCE_LABELS: Record<string, string> = { WYSOKA: 'wysoka', SREDNIA: 'średnia', 'ŚREDNIA': 'średnia', NISKA: 'niska' };
export const confidenceLabel = (value: string | null): string => (value ? CONFIDENCE_LABELS[value.toUpperCase()] ?? value.toLowerCase() : '—');

const list = (items: string[]): string => {
    const more = items.length > SHOWN ? ` (+${items.length - SHOWN} kolejnych)` : '';
    return `${items.slice(0, SHOWN).join('; ')}${more}`;
};

/** Ostrzeżenia i pokrycie po polsku, bez nazw technicznych (plan 12.3). Pusta lista = pełne pokrycie. */
export const coverageNotes = (result: AnalysisResult): string[] => {
    const { coverage } = result;
    const notes: string[] = [];
    if (coverage.missingInputs.length) notes.push(`Nie pobrano z platformy: ${list(coverage.missingInputs)}`);
    if (coverage.unreadable.length) notes.push(`Nie przeczytano: ${list(coverage.unreadable)}`);
    if (coverage.partial.length) notes.push(`Przeczytano niepełnie: ${list(coverage.partial)}`);
    if (coverage.archiveProblems.length) notes.push(`Problem z paczką: ${list(coverage.archiveProblems)}`);
    if (coverage.truncated.length) notes.push(`Model nie widział całości (limit rozmiaru): ${list(coverage.truncated)}`);
    notes.push(...coverage.keywordHits.slice(0, SHOWN));
    if (coverage.keywordHits.length > SHOWN) notes.push(`…i ${coverage.keywordHits.length - SHOWN} kolejnych trafień słów kluczowych poza tym, co widział model.`);
    return [...notes, ...result.warnings];
};

/** Adres oryginału pliku na platformie (po ścieżce z manifestu). */
export const fileUrl = (analysis: Analysis, name: string): string | null =>
    analysis.documents?.files.find((file) => file.path === name)?.url ?? null;

export const EXCLUDED_REASONS: Record<string, string> = { deleted: 'usunięty przez zamawiającego', 'not-published': 'nieopublikowany' };

const quantityText = (item: AnalysisItem): string => (item.quantity === null ? 'brak ilości' : `${item.quantity} szt.`);

/** Jedna pozycja w wierszu do raportu: kategoria, nazwa, ilość, część. */
const itemLine = (item: AnalysisItem): string => {
    const flags = itemFlags(item).filter((flag) => flag !== 'poniżej progu');
    return [
        `${item.category}${item.name ? `: ${item.name}` : ''}`,
        quantityText(item),
        item.part ? `część ${item.part}` : null,
        flags.length ? `(${flags.join(', ')})` : null
    ].filter(Boolean).join(' · ');
};

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** „Kopiuj pozycje": tekst do raportu i wersja HTML (lista), jak w CopyMenu. Bez pozycji null. */
export const itemsForReport = (items: AnalysisItem[]): { text: string; html: string } | null => {
    if (items.length === 0) return null;
    const lines = items.map(itemLine);
    return { text: lines.join('\n'), html: `<ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` };
};

/** Skrót klawiszowy 1–4 w oknie ustawia status w kolejności TENDER_STATUSES; nic innego okno nie przechwytuje. */
export const statusIndexFromKey = (key: string): number | null => (/^[1-4]$/.test(key) ? Number(key) - 1 : null);
