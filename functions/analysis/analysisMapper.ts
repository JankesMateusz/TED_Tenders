// Mapowanie odpowiedzi silnika (snake_case) na model Firestore (camelCase). Jedyne miejsce takiej konwersji (sekcja 5.5 planu).
import { AnalyzeResponse, ContractDownload, ContractItem, ContractResult, ERROR_CODES, ErrorCode } from './contract';

/** Limit dokumentu Firestore to 1 MiB; surowe `extraction` powyżej tego progu nie jest zapisywane. */
export const RAW_MAX_BYTES = 900 * 1024;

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
    location: string | null;
    confidence: string | null;
}

export interface AnalysisResult {
    verdict: ContractResult['verdict'];
    reasons: string[];
    procedureType: string | null;
    acquisitionForm: string | null;
    items: AnalysisItem[];
    files: { name: string; role: string | null; status: string | null; note: string | null; ocr: boolean }[];
    warnings: string[];
    coverage: {
        unreadable: unknown[]; partial: unknown[]; skippedByName: unknown[]; archiveProblems: unknown[];
        truncated: unknown[]; keywordHits: unknown[]; missingInputs: string[];
    };
}

export interface AnalysisDownload {
    path: string;
    status: string;
    bytes: number | null;
    httpStatus: number | null;
    note: string | null;
}

export interface AnalysisEngine {
    engineVersion: string | null;
    promptVersion: string | null;
    model: string | null;
    contractVersion: string;
}

export interface AnalysisUsage {
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    cached: boolean;
    costUsd: number;
    seconds: number;
}

export interface MappedError { code: ErrorCode; message: string; retryable: boolean }

export type MappedResponse =
    | { kind: 'done'; result: AnalysisResult; engine: AnalysisEngine; usage: AnalysisUsage; inputHash: string | null;
        downloads: AnalysisDownload[]; raw: { extraction: unknown; truncated: boolean } }
    | { kind: 'unchanged'; engine: AnalysisEngine; inputHash: string | null; downloads: AnalysisDownload[] }
    | { kind: 'failed'; error: MappedError; engine: AnalysisEngine; downloads: AnalysisDownload[] };

const asErrorCode = (code: string): ErrorCode =>
    (ERROR_CODES as readonly string[]).includes(code) ? code as ErrorCode : 'INTERNAL';

// `quantity_conflict` bywa w silniku napisem (pusty = brak konfliktu) albo wartością logiczną.
const toConflict = (value: ContractItem['quantity_conflict']): boolean =>
    typeof value === 'string' ? value.trim() !== '' : Boolean(value);

export const mapItem = (item: ContractItem): AnalysisItem => ({
    category: item.category,
    name: item.name ?? null,
    quantity: item.quantity ?? null,
    part: item.part ?? null,
    threshold: item.threshold ?? null,
    bundled: Boolean(item.bundled),
    option: Boolean(item.option),
    quantityConflict: toConflict(item.quantity_conflict),
    sourceFile: item.source_file ?? null,
    quote: item.quote ?? null,
    location: item.location ?? null,
    confidence: item.confidence ?? null
});

export const mapDownload = (download: ContractDownload): AnalysisDownload => ({
    path: download.path,
    status: download.status,
    bytes: download.bytes ?? null,
    httpStatus: download.http_status ?? null,
    note: download.note ?? null
});

export const mapResult = (result: ContractResult): AnalysisResult => {
    const coverage = result.coverage ?? {};
    return {
        verdict: result.verdict,
        reasons: result.reasons ?? [],
        procedureType: result.procedure_type ?? null,
        acquisitionForm: result.acquisition_form ?? null,
        items: (result.items ?? []).map(mapItem),
        files: (result.files ?? []).map((file) => ({
            name: file.name, role: file.role ?? null, status: file.status ?? null, note: file.note ?? null, ocr: Boolean(file.ocr)
        })),
        warnings: result.warnings ?? [],
        coverage: {
            unreadable: coverage.unreadable ?? [],
            partial: coverage.partial ?? [],
            skippedByName: coverage.skipped_by_name ?? [],
            archiveProblems: coverage.archive_problems ?? [],
            truncated: coverage.truncated ?? [],
            keywordHits: coverage.keyword_hits ?? [],
            missingInputs: coverage.missing_inputs ?? []
        }
    };
};

export const mapUsage = (result: ContractResult): AnalysisUsage => ({
    inputTokens: result.usage?.input_tokens ?? 0,
    outputTokens: result.usage?.output_tokens ?? 0,
    thinkingTokens: result.usage?.thinking_tokens ?? 0,
    cached: Boolean(result.usage?.cached),
    costUsd: result.usage?.cost_usd ?? 0,
    seconds: result.seconds ?? 0
});

export const mapResponse = (response: AnalyzeResponse): MappedResponse => {
    const engine: AnalysisEngine = {
        engineVersion: response.engine_version ?? null,
        promptVersion: response.prompt_version ?? null,
        model: response.model ?? null,
        contractVersion: response.contract_version
    };
    const downloads = (response.downloads ?? []).map(mapDownload);

    if (response.status === 'unchanged') {
        return { kind: 'unchanged', engine, inputHash: response.input_hash ?? null, downloads };
    }
    if (response.status === 'done' && response.result) {
        const extraction = response.result.extraction ?? null;
        const truncated = Buffer.byteLength(JSON.stringify(extraction)) > RAW_MAX_BYTES;
        return {
            kind: 'done',
            result: mapResult(response.result),
            engine,
            usage: mapUsage(response.result),
            inputHash: response.input_hash ?? null,
            downloads,
            raw: { extraction: truncated ? null : extraction, truncated }
        };
    }
    // `failed` oraz odpowiedź niespójna z kontraktem (np. `done` bez wyniku) kończą się błędem, nigdy cichym sukcesem.
    const error = response.error;
    return {
        kind: 'failed',
        engine,
        downloads,
        error: error
            ? { code: asErrorCode(error.code), message: error.message, retryable: Boolean(error.retryable) }
            : { code: 'INTERNAL', message: 'Odpowiedź usługi analizy jest niezgodna z kontraktem.', retryable: false }
    };
};
