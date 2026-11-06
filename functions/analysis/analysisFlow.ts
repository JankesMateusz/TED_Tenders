import { randomBytes } from 'node:crypto';
import { FieldValue, Firestore, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { AnalyzerHttpError, Analyze } from './analyzerClient';
import { mapResponse } from './analysisMapper';
import { AnalyzeRequest, CONTRACT_VERSION, ErrorCode } from './contract';
import { ResolverError, ResolverResult } from './resolver';
import { TenderRecord } from '../tenders/model';

/**
 * Rdzeń `analyzeTender` i `runAnalysis` (plan 3.4). Wszystkie zależności zewnętrzne (resolver, usługa, kolejka, zegar,
 * limity) są wstrzykiwane, więc całość testuje się na emulatorze Firestore z atrapą usługi.
 * Brak jeszcze: czekania na dokumenty i warunku spokoju (TT-14), dlatego `NO_DOCUMENTS_YET` kończy się tu `needs_manual`.
 */

/** Czas ważności stanu aktywnego; po jego upływie przebieg uznajemy za przerwany i pozwalamy zlecić nowy. */
export const LEASE_MS = 20 * 60 * 1000;
/** Liczba prób zadania w Cloud Tasks (zgodna z `retryConfig.maxAttempts` funkcji `runAnalysis`). */
export const MAX_ATTEMPTS = 3;

export type AnalysisStatus = 'queued' | 'resolving' | 'waiting_documents' | 'analyzing' | 'done' | 'failed' | 'needs_manual';
const ACTIVE: AnalysisStatus[] = ['queued', 'resolving', 'analyzing'];

export interface AnalysisPayload { docId: string; runId: string }

export interface RequestInput { docId: string; force?: boolean; uid: string; email: string }
export type RequestOutcome =
  | { state: 'queued'; runId: string }
  | { state: 'already-running' }
  | { state: 'waiting'; nextCheckAt?: string }
  | { state: 'exists' };

export interface FlowDeps {
  now: () => Date;
  enabled: () => boolean;
  dailyLimit: () => number;
  enqueue: (payload: AnalysisPayload) => Promise<void>;
  resolve: (tender: TenderRecord) => Promise<ResolverResult>;
  analyze: Analyze;
}

type Db = Firestore;
const dbOf = (): Db => getFirestore();

/** Dzień w strefie Europe/Warsaw (RRRR-MM-DD): granica doby licznika budżetu. */
export const warsawDay = (moment: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(moment);
export const budgetPath = (moment: Date): string => `meta/analysisBudget_${warsawDay(moment)}`;

const newRunId = (): string => randomBytes(4).toString('hex');
export const taskIdFor = ({ docId, runId }: AnalysisPayload): string => `${docId.replace(/[^A-Za-z0-9_-]/g, '_')}_${runId}`;

const summary = (status: AnalysisStatus, verdict: string | null, errorCode: string | null, now: Date) => ({
  status, verdict, errorCode, finishedAt: ACTIVE.includes(status) ? null : Timestamp.fromDate(now),
});

/** `analyzeTender`: sprawdza stan i budżet, zakłada przebieg `queued` i kolejkuje zadanie. */
export const requestAnalysis = async (input: RequestInput, deps: FlowDeps): Promise<RequestOutcome> => {
  if (!deps.enabled()) throw new HttpsError('failed-precondition', 'Analiza dokumentacji jest wyłączona.');
  const db = dbOf();
  const now = deps.now();
  const tenderRef = db.doc(`tenders/${input.docId}`);
  const analysisRef = db.doc(`analyses/${input.docId}`);
  const budgetRef = db.doc(budgetPath(now));
  const runId = newRunId();

  const outcome = await db.runTransaction<RequestOutcome>(async (tx) => {
    const [tender, analysis, budget] = await Promise.all([tx.get(tenderRef), tx.get(analysisRef), tx.get(budgetRef)]);
    if (!tender.exists) throw new HttpsError('not-found', 'Nie znaleziono przetargu.');
    const current = analysis.data();

    if (current && ACTIVE.includes(current.status) && current.leaseUntil && current.leaseUntil.toMillis() > now.getTime()) {
      return { state: 'already-running' };
    }
    if (current?.status === 'waiting_documents' && !input.force) {
      return { state: 'waiting', nextCheckAt: current.waiting?.nextCheckAt?.toDate().toISOString() };
    }
    if (current && !input.force && ['done', 'failed', 'needs_manual'].includes(current.status)) return { state: 'exists' };

    if ((budget.data()?.count ?? 0) >= deps.dailyLimit()) {
      throw new HttpsError('resource-exhausted', 'Dzienny limit analiz został wykorzystany. Spróbuj jutro.');
    }

    const t = tender.data() as TenderRecord & { expireAt?: Timestamp };
    const previous = current?.status === 'done' && current.result
      ? {
          verdict: current.result.verdict, inputHash: current.documents?.inputHash ?? null,
          engineVersion: current.engine?.engineVersion ?? null, promptVersion: current.engine?.promptVersion ?? null,
          finishedAt: current.finishedAt ?? null,
        }
      : current?.previous ?? null;
    const base = current?.status === 'done' && current.result ? { result: current.result, documents: current.documents, engine: current.engine, usage: current.usage } : {};

    tx.set(analysisRef, {
      ...base,
      docId: input.docId, source: t.source, publicationNumber: t.publicationNumber,
      status: 'queued', runId, attempt: 0,
      leaseUntil: Timestamp.fromMillis(now.getTime() + LEASE_MS),
      requestedBy: input.uid, requestedByEmail: input.email, requestedAt: Timestamp.fromDate(now),
      startedAt: null, finishedAt: null, error: null, waiting: null, stale: null, budgetCounted: false,
      previous, expireAt: t.expireAt ?? null,
    });
    tx.update(tenderRef, { analysisSummary: summary('queued', current?.result?.verdict ?? null, null, now) });
    return { state: 'queued', runId };
  });

  if (outcome.state === 'queued') await deps.enqueue({ docId: input.docId, runId: outcome.runId });
  return outcome;
};

/** Zapis pod warunkiem, że przebieg w dokumencie to nadal ten sam `runId` (ochrona przed spóźnionym, starym workerem). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const guardedUpdate = async (payload: AnalysisPayload, patch: Record<string, any>, summaryPatch?: ReturnType<typeof summary>): Promise<boolean> => {
  const db = dbOf();
  const ref = db.doc(`analyses/${payload.docId}`);
  return db.runTransaction(async (tx) => {
    // Firestore wymaga wszystkich odczytów przed pierwszym zapisem
    const tenderRef = db.doc(`tenders/${payload.docId}`);
    const [snapshot, tender] = await Promise.all([tx.get(ref), summaryPatch ? tx.get(tenderRef) : Promise.resolve(undefined)]);
    if (!snapshot.exists || snapshot.data()?.runId !== payload.runId) return false;
    tx.update(ref, patch);
    if (summaryPatch && tender?.exists) tx.update(tenderRef, { analysisSummary: summaryPatch });
    return true;
  });
};

const RESOLVER_MESSAGES: Record<string, string> = {
  NO_SOURCE_URL: 'Brak adresu dokumentacji. Otwórz ogłoszenie i sprawdź dokumentację ręcznie.',
  NO_DOCUMENTS_YET: 'Zamawiający nie opublikował jeszcze dokumentacji.',
  UNSUPPORTED_PLATFORM: 'Dokumentacja leży na platformie, której system jeszcze nie obsługuje.',
  PROFILE_NOT_MATCHED: 'Adres prowadzi do profilu zamawiającego, a nie do konkretnego postępowania.',
};

/** Mapowanie odpowiedzi HTTP spoza 200 na kod błędu (sekcja 5.1). */
export const classifyHttpFailure = (error: AnalyzerHttpError): { code: ErrorCode; retryable: boolean; message: string } => {
  if (error.status === 400) return { code: 'INVALID_REQUEST', retryable: false, message: 'Błąd systemu: niepoprawne żądanie analizy (zgłoś).' };
  if (error.status === 401 || error.status === 403) return { code: 'CONFIG_ERROR', retryable: false, message: 'Błąd systemu: brak dostępu do usługi analizy (zgłoś).' };
  if (error.status === 504) return { code: 'TIMEOUT', retryable: false, message: 'Dokumentacja jest zbyt obszerna do automatycznej analizy.' };
  if (error.status === 429 || error.status === 503) return { code: 'MODEL_UNAVAILABLE', retryable: true, message: 'Model jest chwilowo niedostępny, spróbuj później.' };
  return { code: 'INTERNAL', retryable: true, message: 'Wystąpił błąd usługi analizy, spróbuj później.' };
};

/**
 * `runAnalysis`: jedno wykonanie zadania. Rzuca wyjątek tylko wtedy, gdy Cloud Tasks ma ponowić zadanie
 * (błąd przejściowy przed ostatnią próbą); każdy inny wynik jest zapisany w dokumencie.
 */
export const processAnalysis = async (payload: AnalysisPayload, attempt: number, deps: FlowDeps): Promise<void> => {
  const db = dbOf();
  const now = deps.now();
  const ref = db.doc(`analyses/${payload.docId}`);
  const current = (await ref.get()).data();
  if (!current || current.runId !== payload.runId) return; // przebieg zastąpiony nowszym
  if (['done', 'failed', 'needs_manual', 'waiting_documents'].includes(current.status)) return; // zadanie ponowione po zakończeniu

  const tenderSnapshot = await db.doc(`tenders/${payload.docId}`).get();
  const lease = Timestamp.fromMillis(now.getTime() + LEASE_MS);
  const fail = async (code: ErrorCode, message: string, status: AnalysisStatus = 'failed', extra: Record<string, unknown> = {}) => {
    await guardedUpdate(payload, { status, error: { code, message }, finishedAt: Timestamp.fromDate(now), leaseUntil: null, ...extra },
      summary(status, null, code, now));
  };
  if (!tenderSnapshot.exists) return fail('INTERNAL', 'Przetarg wygasł.');

  const started = await guardedUpdate(payload, { status: 'resolving', attempt, leaseUntil: lease, startedAt: current.startedAt ?? Timestamp.fromDate(now) },
    summary('resolving', null, null, now));
  if (!started) return;

  let resolved: ResolverResult;
  try {
    resolved = await deps.resolve(tenderSnapshot.data() as TenderRecord);
  } catch (error) {
    if (!(error instanceof ResolverError)) throw error;
    if (attempt < MAX_ATTEMPTS) throw error;
    return fail('RESOLVER_ERROR', 'Nie udało się pobrać listy plików z platformy, spróbuj później.');
  }
  if (resolved.status !== 'RESOLVED') {
    return fail(resolved.status, RESOLVER_MESSAGES[resolved.status], 'needs_manual',
      { documents: { platform: resolved.platform ?? null, sourceUrl: resolved.sourceUrl ?? null, fingerprint: null, inputHash: null, files: [], excluded: [] } });
  }

  // Budżet: zajmowany raz na przebieg, przed pierwszym wywołaniem usługi (ponowienia zadania go nie zużywają)
  if (!current.budgetCounted) {
    const budgetRef = db.doc(budgetPath(now));
    const ok = await db.runTransaction(async (tx) => {
      const [budget, analysis] = await Promise.all([tx.get(budgetRef), tx.get(ref)]);
      if (analysis.data()?.runId !== payload.runId) return false;
      if ((budget.data()?.count ?? 0) >= deps.dailyLimit()) return null;
      tx.set(budgetRef, { count: FieldValue.increment(1), limit: deps.dailyLimit() }, { merge: true });
      tx.update(ref, { budgetCounted: true });
      return true;
    });
    if (ok === false) return;
    if (ok === null) return fail('BUDGET_EXHAUSTED', 'Dzienny limit analiz został wykorzystany. Spróbuj jutro.');
  }

  const manifestDocuments = {
    platform: resolved.platform, sourceUrl: resolved.sourceUrl, fingerprint: resolved.fingerprint, inputHash: current.documents?.inputHash ?? null,
    files: resolved.files.map((file) => ({ path: file.path, url: file.url, bytes: null, status: 'pending' })), excluded: resolved.excluded,
  };
  await guardedUpdate(payload, { status: 'analyzing', leaseUntil: lease, documents: manifestDocuments }, summary('analyzing', null, null, now));

  const previous = current.previous;
  const request: AnalyzeRequest = {
    contract_version: CONTRACT_VERSION,
    request_id: `${payload.docId}_${payload.runId}`,
    files: resolved.files.map((file) => ({ path: file.path, url: file.url, expected_bytes: null })),
    // Ponowna analiza: usługa pominie model, jeśli treść i wersje silnika są te same co w poprzednim wyniku
    ...(current.result && previous?.inputHash && previous.engineVersion && previous.promptVersion && {
      skip_if_unchanged: { input_hash: previous.inputHash, engine_version: previous.engineVersion, prompt_version: previous.promptVersion },
    }),
  };

  let mapped;
  try {
    mapped = mapResponse(await deps.analyze(request));
  } catch (error) {
    if (!(error instanceof AnalyzerHttpError)) throw error;
    const failure = classifyHttpFailure(error);
    if (failure.retryable && attempt < MAX_ATTEMPTS) throw error;
    return fail(failure.code, failure.message);
  }

  if (mapped.kind === 'failed') {
    if (mapped.error.retryable && attempt < MAX_ATTEMPTS) throw new AnalyzerHttpError(503);
    return fail(mapped.error.code, mapped.error.message, 'failed', { engine: mapped.engine });
  }

  const documents = {
    ...manifestDocuments, inputHash: mapped.inputHash,
    files: mapped.downloads.map((download) => ({
      path: download.path, url: resolved.files.find((file) => file.path === download.path)?.url ?? null, bytes: download.bytes, status: download.status,
    })),
  };

  if (mapped.kind === 'unchanged') {
    // Wynik zostaje poprzedni; odświeżamy tylko czas sprawdzenia
    const kept = current.result;
    await guardedUpdate(payload, {
      status: 'done', checkedAt: Timestamp.fromDate(now), finishedAt: Timestamp.fromDate(now), leaseUntil: null, error: null, unchanged: true, documents,
    }, summary('done', kept?.verdict ?? null, null, now));
    return;
  }

  const costUsd = mapped.usage.costUsd;
  const written = await guardedUpdate(payload, {
    status: 'done', result: mapped.result, engine: mapped.engine, usage: mapped.usage, documents, error: null, unchanged: false,
    finishedAt: Timestamp.fromDate(now), checkedAt: Timestamp.fromDate(now), leaseUntil: null,
  }, summary('done', mapped.result.verdict, null, now));
  if (!written) return;
  await db.doc(`analyses/${payload.docId}/private/raw`).set({ ...mapped.raw, runId: payload.runId, expireAt: current.expireAt ?? null });
  if (costUsd > 0) await db.doc(budgetPath(now)).set({ costUsd: FieldValue.increment(costUsd) }, { merge: true });
};
