import { AnalysisStatus, Verdict } from './AnalysisSummary';

/** Pozycja sprzętu wykryta w dokumentacji (`analyses/{docId}.result.items[]`). */
export interface AnalysisItem {
    category: string;
    name: string | null;
    quantity: number | null;
    part: string | null;
    threshold: number | null;
    bundled: boolean;
    option: boolean;
    quantityConflict: boolean;
    sourceFile: string | null;
    quote: string | null;
    /** Strona lub arkusz cytatu; wypełniane dopiero po zmianie schematu silnika (TE-9). */
    location: string | null;
    confidence: string | null;
}

/** Plik dokumentacji z oceną silnika: czy został użyty, pominięty albo nieczytelny. */
export interface AnalysisResultFile {
    name: string;
    role: string | null;
    status: string | null;
    note: string | null;
    ocr: boolean;
}

export interface AnalysisCoverage {
    unreadable: string[];
    partial: string[];
    skippedByName: string[];
    archiveProblems: string[];
    truncated: string[];
    keywordHits: string[];
    missingInputs: string[];
}

export interface AnalysisResult {
    verdict: Verdict;
    reasons: string[];
    procedureType: string | null;
    acquisitionForm: string | null;
    items: AnalysisItem[];
    files: AnalysisResultFile[];
    warnings: string[];
    coverage: AnalysisCoverage;
}

/** Plik z manifestu: adres oryginału na platformie (pliki nie są u nas przechowywane). */
export interface AnalysisDocumentFile {
    path: string;
    url: string | null;
    status: string;
}

export interface AnalysisDocuments {
    platform: string | null;
    sourceUrl: string | null;
    files: AnalysisDocumentFile[];
    excluded: { name: string; reason: string }[];
}

/** Pełny wynik analizy (`analyses/{docId}`, bez surowego `extraction`). */
export interface Analysis {
    status: AnalysisStatus;
    /** Identyfikator przebiegu; ocena człowieka wskazuje przebieg, którego dotyczy. */
    runId?: string;
    requestedByEmail?: string;
    requestedAt?: Date;
    finishedAt?: Date;
    error?: { code: string; message: string };
    waiting?: { reason: string; nextCheckAt?: Date };
    documentsMaybeIncomplete: boolean;
    stale?: { detectedAt?: Date; changedFiles: string[] };
    documents?: AnalysisDocuments;
    result?: AnalysisResult;
    engine?: { engineVersion: string | null; promptVersion: string | null; model: string | null };
    usage?: { costUsd: number; seconds: number };
}
