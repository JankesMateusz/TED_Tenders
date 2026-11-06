/**
 * Eksport wyników analiz do CSV na potrzeby pilotażu (TT-11): werdykt systemu obok decyzji człowieka, koszt i kody błędów.
 * Czysta logika bez Firestore; skrypt `functions/scripts/exportAnalyses.js` tylko czyta dane i zapisuje plik.
 * Uruchamiać przed upływem TTL (30 dni): po nim wyniki i statusy znikają razem z przetargiem.
 */

export interface ExportAnalysis { [field: string]: any }
export interface ExportTender { [field: string]: any }

export const COLUMNS = [
  'docId', 'source', 'publicationNumber', 'publicationDate', 'title', 'buyerName',
  'verdict', 'humanStatus', 'humanStatusAt', 'agreement',
  'analysisStatus', 'errorCode', 'documentsMaybeIncomplete', 'stale', 'unchanged',
  'items', 'filesTotal', 'filesFailed', 'missingInputs', 'warnings',
  'costUsd', 'seconds', 'cached', 'engineVersion', 'promptVersion', 'model', 'finishedAt', 'requestedByEmail',
] as const;

export type ExportRow = Record<typeof COLUMNS[number], string | number | boolean | null>;

/** Statusy człowieka, które oznaczają „wpisać" (wartości z `tenders.status`). */
const HUMAN_ENTER = ['toEnter', 'entered'];

/**
 * Zgodność werdyktu z decyzją człowieka. `FALSZYWE_ODPUSCIC` to błąd, którego bramka pilotażu nie dopuszcza (0 sztuk):
 * system kazał odpuścić przetarg, który człowiek chciał wpisać.
 */
export const agreement = (verdict: string | null | undefined, humanStatus: string | null | undefined): string => {
  if (!verdict) return 'brak_werdyktu';
  if (!humanStatus) return 'brak_decyzji';
  if (verdict === 'ODPUŚCIĆ' && HUMAN_ENTER.includes(humanStatus)) return 'FALSZYWE_ODPUSCIC';
  if (verdict === 'WPISAĆ' && humanStatus === 'notToEnter') return 'fałszywe_wpisać';
  if (verdict === 'WPISAĆ' && HUMAN_ENTER.includes(humanStatus)) return 'zgodne';
  if (verdict === 'ODPUŚCIĆ' && humanStatus === 'notToEnter') return 'zgodne';
  if (verdict === 'SPRAWDŹ') return humanStatus === 'toClarify' ? 'zgodne' : 'sprawdź';
  return 'różne';
};

const iso = (value: any): string | null => (value && typeof value.toDate === 'function' ? value.toDate().toISOString() : null);

export const buildRow = (docId: string, analysis: ExportAnalysis, tender: ExportTender | undefined): ExportRow => {
  const result = analysis.result;
  const files: { status?: string }[] = analysis.documents?.files ?? [];
  const verdict = result?.verdict ?? null;
  return {
    docId,
    source: analysis.source ?? tender?.source ?? null,
    publicationNumber: analysis.publicationNumber ?? tender?.publicationNumber ?? null,
    publicationDate: tender?.publicationDate ?? null,
    title: tender?.title ?? null,
    buyerName: tender?.buyerName ?? null,
    verdict,
    humanStatus: tender?.status ?? null,
    humanStatusAt: iso(tender?.statusAt),
    agreement: agreement(verdict, tender?.status),
    analysisStatus: analysis.status ?? null,
    errorCode: analysis.error?.code ?? null,
    documentsMaybeIncomplete: Boolean(analysis.documentsMaybeIncomplete),
    stale: Boolean(analysis.stale),
    unchanged: Boolean(analysis.unchanged),
    items: result?.items?.length ?? null,
    filesTotal: files.length || null,
    filesFailed: files.filter((file) => file.status === 'failed').length,
    missingInputs: result?.coverage?.missingInputs?.length ?? null,
    warnings: result?.warnings?.length ?? null,
    costUsd: analysis.usage?.costUsd ?? null,
    seconds: analysis.usage?.seconds ?? null,
    cached: analysis.usage?.cached ?? null,
    engineVersion: analysis.engine?.engineVersion ?? null,
    promptVersion: analysis.engine?.promptVersion ?? null,
    model: analysis.engine?.model ?? null,
    finishedAt: iso(analysis.finishedAt),
    requestedByEmail: analysis.requestedByEmail ?? null,
  };
};

/** Pole CSV: cudzysłowy i separator są escapowane, a tekst zaczynający się od znaku formuły dostaje apostrof (Excel). */
export const csvField = (value: string | number | boolean | null, separator = ';'): string => {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /["\r\n]/.test(text) || text.includes(separator) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV ze średnikiem (polski Excel) i BOM-em, żeby polskie znaki otworzyły się poprawnie. */
export const toCsv = (rows: ExportRow[], separator = ';'): string =>
  `﻿${[COLUMNS.join(separator), ...rows.map((row) => COLUMNS.map((column) => csvField(row[column], separator)).join(separator))].join('\r\n')}\r\n`;

export interface ExportSummary {
  total: number;
  withVerdict: number;
  falseSkips: number;
  costUsd: number;
  byVerdict: Record<string, number>;
}

export const summarize = (rows: ExportRow[]): ExportSummary => {
  const byVerdict: Record<string, number> = {};
  for (const row of rows) if (row.verdict) byVerdict[String(row.verdict)] = (byVerdict[String(row.verdict)] ?? 0) + 1;
  return {
    total: rows.length,
    withVerdict: rows.filter((row) => row.verdict).length,
    falseSkips: rows.filter((row) => row.agreement === 'FALSZYWE_ODPUSCIC').length,
    costUsd: Math.round(rows.reduce((sum, row) => sum + (typeof row.costUsd === 'number' ? row.costUsd : 0), 0) * 10000) / 10000,
    byVerdict,
  };
};
