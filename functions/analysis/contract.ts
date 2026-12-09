// Kontrakt v1 z Tender Explorerem (snake_case, JSON po HTTP). Źródło prawdy: contracts/v1/ w repozytorium silnika;
// kopia przykładów leży w __fixtures__/. Pola opcjonalne celowo luźne: nowe pola zgodne wstecz nie mogą psuć mappera.

export const CONTRACT_VERSION = '1';

export interface AnalyzeRequestFile {
    path: string;
    url?: string;
    gcs_uri?: string;
    expected_bytes?: number | null;
}

export interface AnalyzeRequest {
    contract_version: typeof CONTRACT_VERSION;
    request_id: string;
    files: AnalyzeRequestFile[];
    skip_if_unchanged?: { input_hash: string; engine_version: string; prompt_version: string };
}

export interface ContractDownload {
    path: string;
    status: 'ok' | 'failed' | string;
    bytes?: number;
    http_status?: number;
    note?: string | null;
}

export interface ContractItem {
    category: string;
    name?: string | null;
    quantity?: number | null;
    part?: string | null;
    threshold?: number | null;
    bundled?: boolean;
    option?: boolean;
    quantity_conflict?: boolean | string | null;
    source_file?: string | null;
    quote?: string | null;
    location?: string | null;
    confidence?: string | null;
}

export interface ContractFile {
    name: string;
    role?: string | null;
    status?: string | null;
    note?: string | null;
    ocr?: boolean;
}

export interface ContractCoverage {
    unreadable?: unknown[];
    partial?: unknown[];
    skipped_by_name?: unknown[];
    archive_problems?: unknown[];
    truncated?: unknown[];
    keyword_hits?: unknown[];
    missing_inputs?: string[];
}

export interface ContractUsage {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cached?: boolean;
    cost_usd?: number | null;
}

export interface ContractResult {
    verdict: 'WPISAĆ' | 'SPRAWDŹ' | 'ODPUŚCIĆ';
    reasons?: string[];
    procedure_type?: string | null;
    acquisition_form?: string | null;
    items?: ContractItem[];
    files?: ContractFile[];
    warnings?: string[];
    coverage?: ContractCoverage;
    usage?: ContractUsage;
    seconds?: number;
    extraction?: unknown;
}

export interface ContractError {
    code: string;
    message: string;
    retryable: boolean;
}

export interface AnalyzeResponse {
    contract_version: string;
    request_id: string;
    status: 'done' | 'unchanged' | 'failed';
    engine_version?: string;
    prompt_version?: string;
    model?: string;
    input_hash?: string | null;
    downloads?: ContractDownload[];
    result: ContractResult | null;
    error: ContractError | null;
}

/** Kody błędów z sekcji 5.2 planu (wspólny słownik). */
export const ERROR_CODES = [
    'NO_SOURCE_URL', 'NO_DOCUMENTS_YET', 'UNSUPPORTED_PLATFORM', 'PROFILE_NOT_MATCHED', 'RESOLVER_ERROR',
    'INVALID_REQUEST', 'CONFIG_ERROR', 'DOWNLOAD_FAILED', 'TOO_LARGE', 'NO_READABLE_DOCS',
    'MODEL_UNAVAILABLE', 'MODEL_ERROR', 'TIMEOUT', 'BUDGET_EXHAUSTED', 'INTERNAL', 'CANCELLED'
] as const;
export type ErrorCode = typeof ERROR_CODES[number];
