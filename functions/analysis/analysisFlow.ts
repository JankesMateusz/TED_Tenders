import { randomBytes } from 'node:crypto';
import { FieldValue, Firestore, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { AnalyzerHttpError, Analyze } from './analyzerClient';
import { mapResponse } from './analysisMapper';
import { AnalyzeRequest, CONTRACT_VERSION, ErrorCode } from './contract';
import { ResolverResult } from './resolver';
import { downloadPolicyOf } from './resolver/downloadPolicy';
import { TenderRecord } from '../tenders/model';
import { nextCheckTime, MAX_CHECKS } from './docsCheck/schedule';
import { changedPaths, evaluateQuiet, shouldScheduleStaleCheck, staleCheckTime } from './waiting';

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
/** Stany bez wyniku końcowego: `finishedAt` w podsumowaniu zostaje pusty. */
const UNFINISHED: AnalysisStatus[] = [...ACTIVE, 'waiting_documents'];

/**
 * Zadanie kolejki. `check` numeruje ponowne sprawdzenia podczas czekania na dokumenty (1, 2, ...), a `kind: 'stale'`
 * oznacza kontrolę listy plików po zakończonej analizie.
 */
export interface AnalysisPayload { docId: string; runId: string; check?: number; kind?: 'stale' }

/** Pliki wgrane ręcznie (TT-12): leżą w Storage, `gcsUri` trafia do usługi zamiast adresu z platformy. */
export interface UploadedFiles { uploadId: string; files: { path: string; gcsUri: string; bytes: number }[] }

export interface RequestInput {
  docId: string; force?: boolean; uid: string; email: string;
  /** Analiza z ręcznie wgranych plików: pomija resolver i czekanie na dokumenty, zawsze zastępuje poprzedni wynik. */
  upload?: UploadedFiles;
  /** „Analizuj teraz mimo to": pomija czekanie na warunek spokoju, wynik dostaje flagę `documentsMaybeIncomplete`. */
  skipQuiet?: boolean;
}
export type RequestOutcome =
  | { state: 'queued'; runId: string }
  | { state: 'already-running' }
  | { state: 'waiting'; nextCheckAt?: string }
  | { state: 'exists' };

export interface FlowDeps {
  now: () => Date;
  enabled: () => boolean;
  dailyLimit: () => number;
  enqueue: (payload: AnalysisPayload, when?: Date) => Promise<void>;
  quietMinutes: () => number;
  resolve: (tender: TenderRecord) => Promise<ResolverResult>;
  analyze: Analyze;
}

type Db = Firestore;
const dbOf = (): Db => getFirestore();

/** Dzień w strefie Europe/Warsaw (RRRR-MM-DD): granica doby licznika budżetu. */
export const warsawDay = (moment: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(moment);
export const budgetPath = (moment: Date): string => `meta/analysisBudget_${warsawDay(moment)}`;

const newRunId = (): string => randomBytes(4).toString('hex');
export const taskIdFor = ({ docId, runId, check, kind }: AnalysisPayload): string =>
  `${docId.replace(/[^A-Za-z0-9_-]/g, '_')}_${runId}${kind === 'stale' ? '_stale' : check ? `_c${check}` : ''}`;

/**
 * Skrót stanu na przetargu (`tenders/{docId}.analysisSummary`): lista pokazuje plakietkę bez osobnych nasłuchów.
 * `nextCheckAt` (czekanie), `maybeIncomplete` i `stale` pozwalają karcie opisać stan bez czytania pełnego wyniku.
 */
const summary = (
  status: AnalysisStatus, verdict: string | null, errorCode: string | null, now: Date,
  extra: { nextCheckAt?: Date; maybeIncomplete?: boolean } = {},
) => ({
  status, verdict, errorCode, finishedAt: UNFINISHED.includes(status) ? null : Timestamp.fromDate(now),
  ...(extra.nextCheckAt && { nextCheckAt: Timestamp.fromDate(extra.nextCheckAt) }),
  ...(extra.maybeIncomplete && { maybeIncomplete: true }),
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
    if (current?.status === 'waiting_documents' && !input.force && !input.skipQuiet && !input.upload) {
      return { state: 'waiting', nextCheckAt: current.waiting?.nextCheckAt?.toDate().toISOString() };
    }
    if (current && !input.force && !input.upload && ['done', 'failed', 'needs_manual'].includes(current.status)) return { state: 'exists' };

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
      startedAt: null, finishedAt: null, error: null, waiting: null, stale: null, budgetCounted: false, skipQuiet: input.skipQuiet === true, documentsMaybeIncomplete: false,
      upload: input.upload ?? null,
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

/** Wgrane pliki udają wynik resolvera: bez odcisku listy (nie ma co porównywać) i bez daty publikacji (brak kontroli po analizie). */
const uploadedAsResolved = (upload: UploadedFiles): Extract<ResolverResult, { status: 'RESOLVED' }> => ({
  status: 'RESOLVED', platform: 'upload' as never, sourceUrl: '', excluded: [], fingerprint: '',
  files: upload.files.map((file, index) => ({ path: file.path, url: '', platformFileId: String(index) })),
});

const RESOLVER_MESSAGES: Record<string, string> = {
  NO_SOURCE_URL: 'Brak adresu dokumentacji. Otwórz ogłoszenie i sprawdź dokumentację ręcznie.',
  NO_DOCUMENTS_YET: 'Zamawiający nie opublikował jeszcze dokumentacji.',
  UNSUPPORTED_PLATFORM: 'Dokumentacja leży na platformie, z której nie pobieramy plików automatycznie. Pobierz je ze strony postępowania i wgraj ręcznie.',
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
  if (payload.kind === 'stale') return processStaleCheck(payload, current, deps);
  if (['done', 'failed', 'needs_manual'].includes(current.status)) return; // zadanie ponowione po zakończeniu
  // Zadanie czekania jest ważne tylko dla następnego numeru sprawdzenia; stare lub zdublowane nic nie robi
  if (current.status === 'waiting_documents' && payload.check !== (current.waiting?.checks ?? 0) + 1) return;
  const previousChecks: number = current.status === 'waiting_documents' || current.waiting ? (current.waiting?.checks ?? 0) : 0;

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

  const upload = current.upload as UploadedFiles | null | undefined;
  let resolved: ResolverResult;
  try {
    resolved = upload ? uploadedAsResolved(upload) : await deps.resolve(tenderSnapshot.data() as TenderRecord);
  } catch (error) {
    // Także błąd nieoczekiwany (sieć, parsowanie): po ostatniej próbie kończymy przebieg, zamiast zostawiać „resolving”
    if (attempt < MAX_ATTEMPTS) throw error;
    return fail('RESOLVER_ERROR', 'Nie udało się pobrać listy plików z platformy, spróbuj później.');
  }
  const checks = previousChecks + 1;
  const firstCheckAt = current.waiting?.firstCheckAt ?? Timestamp.fromDate(now);
  /** Przechodzi w czekanie: najpierw zadanie w kolejce (deduplikowane po numerze), potem zapis stanu. */
  const wait = async (reason: 'NO_DOCUMENTS_YET' | 'QUIET_PERIOD', nextCheckAt: Date, fingerprint: string | null, source: { platform?: string | null; sourceUrl?: string | null }) => {
    await deps.enqueue({ docId: payload.docId, runId: payload.runId, check: checks + 1 }, nextCheckAt);
    await guardedUpdate(payload, {
      status: 'waiting_documents', leaseUntil: null, error: null,
      waiting: { reason, checks, firstCheckAt, nextCheckAt: Timestamp.fromDate(nextCheckAt), lastFingerprint: fingerprint, platform: source.platform ?? null, sourceUrl: source.sourceUrl ?? null },
    }, summary('waiting_documents', null, null, now, { nextCheckAt }));
  };

  if (resolved.status === 'NO_DOCUMENTS_YET') {
    const next = nextCheckTime(checks, now);
    if (next) return wait('NO_DOCUMENTS_YET', next, null, resolved);
    // Po wyczerpaniu sprawdzeń (ok. 36 h) oddajemy sprawę człowiekowi
  }
  if (resolved.status !== 'RESOLVED') {
    return fail(resolved.status, RESOLVER_MESSAGES[resolved.status], 'needs_manual',
      { documents: { platform: resolved.platform ?? null, sourceUrl: resolved.sourceUrl ?? null, fingerprint: null, inputHash: null, files: [], excluded: [] } });
  }

  // Polityka pobierania: z platform, które nie są na liście `auto`, niczego nie pobieramy (ręczne wgranie nie przechodzi tędy)
  if (!upload && downloadPolicyOf(resolved.platform) !== 'auto') {
    return fail('UNSUPPORTED_PLATFORM', RESOLVER_MESSAGES.UNSUPPORTED_PLATFORM, 'needs_manual',
      { documents: { platform: resolved.platform, sourceUrl: resolved.sourceUrl, fingerprint: null, inputHash: null, files: [], excluded: [] } });
  }

  // Warunek spokoju (plan 3.6 B): analiza rusza dopiero, gdy zestaw plików przestał się zmieniać
  let maybeIncomplete = false;
  const quiet = upload ? { quiet: true as const } : evaluateQuiet({
    files: resolved.files, fingerprint: resolved.fingerprint, lastFingerprint: current.waiting?.lastFingerprint,
    noticePublishedAt: resolved.noticePublishedAt, now, quietMinutes: deps.quietMinutes(),
  });
  if (!quiet.quiet) {
    if (current.skipQuiet === true || checks >= MAX_CHECKS) maybeIncomplete = true;
    else return wait('QUIET_PERIOD', quiet.nextCheckAt, resolved.fingerprint, resolved);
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

  const urlByPath = new Map(resolved.files.map((file) => [file.path, file.url] as const));
  const manifestDocuments = {
    platform: resolved.platform, sourceUrl: resolved.sourceUrl, fingerprint: resolved.fingerprint, inputHash: current.documents?.inputHash ?? null,
    files: resolved.files.map((file) => ({ path: file.path, url: upload ? null : file.url, bytes: null, status: 'pending' })), excluded: resolved.excluded,
  };
  await guardedUpdate(payload, { status: 'analyzing', leaseUntil: lease, documents: manifestDocuments, waiting: null, documentsMaybeIncomplete: maybeIncomplete }, summary('analyzing', null, null, now));

  const previous = current.previous;
  const request: AnalyzeRequest = {
    contract_version: CONTRACT_VERSION,
    request_id: `${payload.docId}_${payload.runId}`,
    files: upload
      ? upload.files.map((file) => ({ path: file.path, gcs_uri: file.gcsUri, expected_bytes: file.bytes }))
      : resolved.files.map((file) => ({ path: file.path, url: file.url, expected_bytes: null })),
    // Ponowna analiza: usługa pominie model, jeśli treść i wersje silnika są te same co w poprzednim wyniku
    ...(current.result && previous?.inputHash && previous.engineVersion && previous.promptVersion && {
      skip_if_unchanged: { input_hash: previous.inputHash, engine_version: previous.engineVersion, prompt_version: previous.promptVersion },
    }),
  };

  let mapped;
  try {
    mapped = mapResponse(await deps.analyze(request));
  } catch (error) {
    if (!(error instanceof AnalyzerHttpError)) {
      if (attempt < MAX_ATTEMPTS) throw error;
      return fail('INTERNAL', 'Wystąpił błąd usługi analizy, spróbuj później.');
    }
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
      path: download.path, url: upload ? null : urlByPath.get(download.path) ?? null, bytes: download.bytes, status: download.status,
    })),
  };

  if (mapped.kind === 'unchanged') {
    // Wynik zostaje poprzedni; odświeżamy tylko czas sprawdzenia
    const kept = current.result;
    await guardedUpdate(payload, {
      status: 'done', checkedAt: Timestamp.fromDate(now), finishedAt: Timestamp.fromDate(now), leaseUntil: null, error: null, unchanged: true, documents,
    }, summary('done', kept?.verdict ?? null, null, now, { maybeIncomplete }));
    return;
  }

  const costUsd = mapped.usage.costUsd;
  const written = await guardedUpdate(payload, {
    status: 'done', result: mapped.result, engine: mapped.engine, usage: mapped.usage, documents, error: null, unchanged: false,
    finishedAt: Timestamp.fromDate(now), checkedAt: Timestamp.fromDate(now), leaseUntil: null, documentsMaybeIncomplete: maybeIncomplete,
  }, summary('done', mapped.result.verdict, null, now, { maybeIncomplete }));
  if (!written) return;
  await db.doc(`analyses/${payload.docId}/private/raw`).set({ ...mapped.raw, runId: payload.runId, expireAt: current.expireAt ?? null });
  if (costUsd > 0) await db.doc(budgetPath(now)).set({ costUsd: FieldValue.increment(costUsd) }, { merge: true });

  // Kontrola po analizie (plan 3.6 D): świeże ogłoszenie mogło dostać kolejne pliki po naszym pobraniu
  if (shouldScheduleStaleCheck(resolved.noticePublishedAt, now)) {
    try {
      await deps.enqueue({ docId: payload.docId, runId: payload.runId, kind: 'stale' }, staleCheckTime(now));
    } catch (error) {
      console.warn('Nie udało się zaplanować kontroli po analizie', payload.docId, error); // wynik jest już zapisany
    }
  }
};

/** Kontrola po analizie: tylko resolver. Zmiana listy plików oznacza wynik jako nieaktualny, bez ponownej analizy i bez kosztu. */
const processStaleCheck = async (payload: AnalysisPayload, current: FirebaseFirestore.DocumentData, deps: FlowDeps): Promise<void> => {
  if (current.status !== 'done' || !current.documents?.fingerprint) return;
  const tender = await dbOf().doc(`tenders/${payload.docId}`).get();
  if (!tender.exists) return;
  const resolved = await deps.resolve(tender.data() as TenderRecord); // błąd platformy: zadanie zostanie ponowione
  if (resolved.status !== 'RESOLVED' || resolved.fingerprint === current.documents.fingerprint) return;
  const before = (current.documents.files as { path: string }[]).map((file) => file.path);
  const marked = await guardedUpdate(payload, {
    stale: { detectedAt: Timestamp.fromDate(deps.now()), changedFiles: changedPaths(before, resolved.files.map((file) => file.path)) },
  });
  if (!marked) return;
  try {
    await dbOf().doc(`tenders/${payload.docId}`).update({ 'analysisSummary.stale': true });
  } catch (error) {
    if ((error as { code?: number }).code !== 5) throw error; // przetarg wygasł w międzyczasie
  }
};

/** Anulowanie czekania na dokumenty z karty przetargu. Zwraca true, jeśli przetarg rzeczywiście czekał. */
export const cancelWaiting = async (docId: string, deps: Pick<FlowDeps, 'now'>): Promise<boolean> => {
  const db = dbOf();
  const now = deps.now();
  return db.runTransaction(async (tx) => {
    const ref = db.doc(`analyses/${docId}`);
    const tenderRef = db.doc(`tenders/${docId}`);
    const [analysis, tender] = await Promise.all([tx.get(ref), tx.get(tenderRef)]);
    if (analysis.data()?.status !== 'waiting_documents') return false;
    // Czekanie na okres spokoju znaczy, że pliki już są: nie wolno twierdzić, że dokumentacji brak
    const documentsExist = analysis.data()?.waiting?.reason === 'QUIET_PERIOD';
    const error = documentsExist
      ? { code: 'CANCELLED' as const, message: 'Oczekiwanie anulowane. Dokumentacja jest dostępna, uruchom analizę ponownie.' }
      : { code: 'NO_DOCUMENTS_YET' as const, message: 'Czekanie na dokumenty zostało anulowane.' };
    tx.update(ref, { status: 'needs_manual', cancelled: true, leaseUntil: null, finishedAt: Timestamp.fromDate(now), error });
    if (tender.exists) tx.update(tenderRef, { analysisSummary: summary('needs_manual', null, error.code, now) });
    return true;
  });
};
