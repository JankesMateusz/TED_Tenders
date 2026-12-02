import { AnalysisStatus, AnalysisSummary, Verdict } from '../types/AnalysisSummary';
import { Tender } from '../types/Tender';
import { formatCheckTime } from './docsCheck';

/**
 * Czy interfejs oferuje uruchamianie analiz. Plakietki wyników widać zawsze, gdy serwer je zapisał,
 * ale przycisk „Analizuj" pojawia się dopiero po włączeniu backendu (REACT_APP_ANALYSIS_ENABLED=true).
 */
export const ANALYSIS_UI_ENABLED = process.env.REACT_APP_ANALYSIS_ENABLED === 'true';

export const ANALYSIS_STATUSES: AnalysisStatus[] = ['queued', 'resolving', 'waiting_documents', 'analyzing', 'done', 'failed', 'needs_manual'];
export const VERDICTS: Verdict[] = ['WPISAĆ', 'SPRAWDŹ', 'ODPUŚCIĆ'];

export const isAnalysisStatus = (value: unknown): value is AnalysisStatus =>
    typeof value === 'string' && (ANALYSIS_STATUSES as string[]).includes(value);

export const isVerdict = (value: unknown): value is Verdict =>
    typeof value === 'string' && (VERDICTS as string[]).includes(value);

/** Wygląd plakietki: kolory werdyktów różnią się od kolorów statusów, a `ODPUŚCIĆ` jest szare, nie czerwone (D7, plan 12.1). */
export type AnalysisTone = 'enter' | 'check' | 'skip' | 'neutral' | 'warn';

export interface AnalysisBadgeInfo {
    text: string;
    title: string;
    tone: AnalysisTone;
}

const VERDICT_TONE: Record<Verdict, AnalysisTone> = { 'WPISAĆ': 'enter', 'SPRAWDŹ': 'check', 'ODPUŚCIĆ': 'skip' };

const VERDICT_TITLE: Record<Verdict, string> = {
    'WPISAĆ': 'System ocenił, że przetarg spełnia progi. To podpowiedź, decyzję podejmuje człowiek.',
    'SPRAWDŹ': 'System nie jest pewien. Zajrzyj do dokumentacji.',
    'ODPUŚCIĆ': 'System nie znalazł pozycji powyżej progów. To podpowiedź, nie zakaz: przy wątpliwościach zajrzyj do dokumentacji.'
};

const ERROR_TITLES: Record<string, string> = {
    NO_SOURCE_URL: 'Brak adresu dokumentacji.',
    NO_DOCUMENTS_YET: 'Zamawiający nie opublikował dokumentacji w oczekiwanym czasie.',
    UNSUPPORTED_PLATFORM: 'Dokumentacja leży na platformie, z której nie pobieramy plików automatycznie. Wgraj je ręcznie.',
    PROFILE_NOT_MATCHED: 'Adres prowadzi do profilu zamawiającego, a nie do konkretnego postępowania.',
    RESOLVER_ERROR: 'Nie udało się pobrać listy plików z platformy.',
    DOWNLOAD_FAILED: 'Nie udało się pobrać plików z platformy.',
    TOO_LARGE: 'Dokumentacja jest za duża do automatycznej analizy.',
    NO_READABLE_DOCS: 'Brak czytelnych plików w dokumentacji.',
    MODEL_UNAVAILABLE: 'Model był chwilowo niedostępny.',
    MODEL_ERROR: 'Model zwrócił błąd.',
    TIMEOUT: 'Dokumentacja jest zbyt obszerna do automatycznej analizy.',
    BUDGET_EXHAUSTED: 'Dzienny limit analiz został wykorzystany.',
    CANCELLED: 'Oczekiwanie anulowane. Dokumentacja jest dostępna, uruchom analizę ponownie.'
};

const errorTitle = (code: string | undefined): string => (code && ERROR_TITLES[code]) || 'Wystąpił błąd analizy.';

/** Plakietka systemowa z wynikiem analizy (plan 12.2). Null, gdy przetarg nie ma żadnej analizy. */
export const analysisBadge = (tender: Tender, now: Date = new Date()): AnalysisBadgeInfo | null => {
    const summary = tender.analysisSummary;
    if (!summary) return null;

    switch (summary.status) {
        case 'queued':
        case 'resolving':
        case 'analyzing':
            return { text: '⏳ analiza…', title: 'Analiza dokumentacji trwa. Wynik pojawi się tutaj sam.', tone: 'neutral' };
        case 'waiting_documents':
            return {
                text: summary.nextCheckAt ? `⏳ czekam na komplet (do ${formatCheckTime(summary.nextCheckAt, now)})` : '⏳ czekam na komplet dokumentów',
                title: 'System czeka, aż zamawiający opublikuje komplet plików, i uruchomi analizę sam. Możesz przestać czekać albo uruchomić analizę teraz.',
                tone: 'neutral'
            };
        case 'done': {
            if (!summary.verdict) return null;
            const notes = [summary.stale ? '⚠ nowe pliki' : null, summary.maybeIncomplete ? '⚠ dokumentacja mogła być niepełna' : null].filter(Boolean);
            const warnings = [
                summary.stale ? 'Lista plików zmieniła się po analizie.' : null,
                summary.maybeIncomplete ? 'Analizę uruchomiono, zanim zamawiający mógł dodać wszystkie pliki.' : null
            ].filter(Boolean);
            return {
                text: `◆ ${summary.verdict}${notes.length ? ` · ${notes.join(' · ')}` : ''}`,
                title: [VERDICT_TITLE[summary.verdict], ...warnings].join(' '),
                tone: VERDICT_TONE[summary.verdict]
            };
        }
        case 'failed':
            return { text: '⚠ analiza nieudana', title: errorTitle(summary.errorCode), tone: 'warn' };
        case 'needs_manual':
            return { text: '📄 wymaga ręcznego sprawdzenia', title: `${errorTitle(summary.errorCode)} Sprawdź dokumentację samodzielnie.`, tone: 'warn' };
    }
};

export type AnalysisActionKind = 'analyze' | 'reanalyze' | 'running' | 'waiting' | 'open';

export interface AnalysisAction {
    kind: AnalysisActionKind;
    label: string;
    title: string;
    disabled: boolean;
}

export const ANONYMOUS_ANALYSIS_HINT = 'Zaloguj się, aby uruchomić analizę';

/**
 * Główny przycisk analizy na karcie (plan 12.2): „Analizuj" → „Analizuję…" → „Czekam na dokumenty" → „Ocena".
 * Null, gdy interfejs nie oferuje analiz albo przetarg nie ma sensu analizować (poza listą IT i bez wyniku).
 */
export const analysisAction = (
    tender: Tender,
    options: { enabled: boolean; isRealAccount: boolean; canAnalyze: boolean }
): AnalysisAction | null => {
    const summary: AnalysisSummary | undefined = tender.analysisSummary;
    const status = summary?.status;

    // Wynik i jego otwarcie są dostępne zawsze, także gdy uruchamianie wyłączono
    if (status === 'done') return { kind: 'open', label: 'Ocena', title: 'Pokaż szczegóły oceny', disabled: false };
    if (!options.enabled || !options.canAnalyze) return null;

    const gate = (action: Omit<AnalysisAction, 'disabled'>): AnalysisAction =>
        options.isRealAccount ? { ...action, disabled: false } : { ...action, title: ANONYMOUS_ANALYSIS_HINT, disabled: true };

    switch (status) {
        case 'queued':
        case 'resolving':
        case 'analyzing':
            return { kind: 'running', label: 'Analizuję…', title: 'Analiza trwa', disabled: true };
        case 'waiting_documents':
            return gate({ kind: 'waiting', label: 'Czekam na dokumenty', title: 'Przestań czekać na dokumenty' });
        case 'failed':
        case 'needs_manual':
            return gate({ kind: 'reanalyze', label: 'Analizuj ponownie', title: 'Spróbuj jeszcze raz' });
        default:
            return gate({ kind: 'analyze', label: 'Analizuj', title: 'Pobierz dokumentację i oceń przetarg' });
    }
};
