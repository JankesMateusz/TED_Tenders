import { getFunctions } from 'firebase-admin/functions';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { REGION, requireRole } from '../access';
import { AnalysisPayload, FlowDeps, MAX_ATTEMPTS, cancelWaiting, processAnalysis, requestAnalysis, taskIdFor } from './analysisFlow';
import { createAnalyzer } from './analyzerClient';
import { ANALYSIS_DAILY_LIMIT, ANALYSIS_ENABLED, ANALYZER_URL, QUIET_MINUTES } from './config';
import { resolveDocuments } from './resolver';

export const ANALYSIS_TASK = 'runAnalysis';

const enqueueAnalysis = async (payload: AnalysisPayload, when?: Date): Promise<void> => {
  try {
    await getFunctions().taskQueue(`locations/${REGION}/functions/${ANALYSIS_TASK}`).enqueue(payload, { id: taskIdFor(payload), ...(when && { scheduleTime: when }) });
  } catch (error) {
    if ((error as { code?: string }).code === 'functions/task-already-exists') return;
    throw error;
  }
};

const productionDeps = (): FlowDeps => ({
  now: () => new Date(),
  enabled: () => ANALYSIS_ENABLED.value() && ANALYZER_URL.value() !== '',
  dailyLimit: () => ANALYSIS_DAILY_LIMIT.value(),
  enqueue: enqueueAnalysis,
  quietMinutes: () => QUIET_MINUTES.value(),
  resolve: resolveDocuments,
  analyze: (request) => createAnalyzer(ANALYZER_URL.value())(request),
});

/** Zlecenie analizy z karty przetargu (plan 5.3). Tylko konta z rolą (D1): akcja kosztuje model i zapytania do platform. */
export const analyzeTender = onCall<{ docId?: string; force?: boolean; skipQuiet?: boolean }>({ region: REGION, timeoutSeconds: 60 }, async (request) => {
  const uid = requireRole(request);
  const docId = request.data?.docId;
  if (typeof docId !== 'string' || !docId || docId.includes('/')) throw new HttpsError('invalid-argument', 'Brak identyfikatora przetargu.');
  return requestAnalysis(
    { docId, force: request.data?.force === true, skipQuiet: request.data?.skipQuiet === true, uid, email: typeof request.auth?.token.email === 'string' ? request.auth.token.email : 'Gość' },
    productionDeps(),
  );
});

/** Kolejka analiz: współbieżność 1 (kontrola kosztów i obciążenia platform), do 3 prób, limit czasu zgodny z usługą. */
export const runAnalysis = onTaskDispatched<AnalysisPayload>(
  {
    region: REGION,
    retryConfig: { maxAttempts: MAX_ATTEMPTS, minBackoffSeconds: 60 },
    rateLimits: { maxConcurrentDispatches: 1 },
    timeoutSeconds: 1200,
    memory: '256MiB',
  },
  async (request) => {
    const { docId, runId, check, kind } = request.data ?? {};
    if (typeof docId !== 'string' || !docId || typeof runId !== 'string' || !runId) return;
    // `retryCount` liczy ponowienia od 0, a numer próby od 1
    await processAnalysis(
      { docId, runId, ...(Number.isInteger(check) && { check }), ...(kind === 'stale' && { kind }) },
      (request.retryCount ?? 0) + 1,
      productionDeps(),
    );
  },
);

/** Anulowanie czekania na dokumenty („Przestań czekać"). Zadanie w kolejce przy najbliższym uruchomieniu zobaczy zmieniony stan i nic nie zrobi. */
export const cancelAnalysisWait = onCall<{ docId?: string }>({ region: REGION, timeoutSeconds: 30 }, async (request) => {
  requireRole(request);
  const docId = request.data?.docId;
  if (typeof docId !== 'string' || !docId || docId.includes('/')) throw new HttpsError('invalid-argument', 'Brak identyfikatora przetargu.');
  return { cancelled: await cancelWaiting(docId, productionDeps()) };
});
