import { GoogleAuth } from 'google-auth-library';
import { AnalyzeRequest, AnalyzeResponse } from './contract';

/** Odpowiedź usługi inna niż 200 (sekcja 5.1, tabela „Odpowiedzi nie-200") albo brak odpowiedzi (`status` = 0). */
export class AnalyzerHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body?: { error?: { code?: string; message?: string; retryable?: boolean } },
  ) {
    super(`Usługa analizy odpowiedziała statusem ${status}`);
    this.name = 'AnalyzerHttpError';
  }
}

/** Timeout żądania (TT-5): nieco poniżej limitu Cloud Run (900 s), żeby błąd zdążył wrócić jako `TIMEOUT`. */
export const ANALYZER_TIMEOUT_MS = 960 * 1000;

export type Analyze = (request: AnalyzeRequest) => Promise<AnalyzeResponse>;

const auth = new GoogleAuth();

const isLocal = (baseUrl: string): boolean => /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(baseUrl);

/** Lokalna usługa (emulatory, `scripts/dev_service.py`): zwykłe żądanie bez ID tokenu, tylko dla adresów loopback. */
const localAnalyzer = (baseUrl: string): Analyze => async (request) => {
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(ANALYZER_TIMEOUT_MS),
    });
  } catch {
    throw new AnalyzerHttpError(0);
  }
  const body = await response.json().catch(() => undefined);
  if (!response.ok) throw new AnalyzerHttpError(response.status, body);
  return body as AnalyzeResponse;
};

/** Klient prywatnej usługi Cloud Run: ID token z audience równym adresowi usługi. */
export const createAnalyzer = (baseUrl: string): Analyze => async (request) => {
  if (isLocal(baseUrl)) return localAnalyzer(baseUrl)(request);
  const client = await auth.getIdTokenClient(baseUrl);
  try {
    const response = await client.request<AnalyzeResponse>({
      url: `${baseUrl.replace(/\/+$/, '')}/v1/analyze`,
      method: 'POST',
      data: request,
      timeout: ANALYZER_TIMEOUT_MS,
    });
    return response.data;
  } catch (error) {
    const failure = error as { response?: { status?: number; data?: AnalyzerHttpError['body'] }; code?: string };
    if (failure.response?.status) throw new AnalyzerHttpError(failure.response.status, failure.response.data);
    // Zerwane połączenie lub timeout po stronie klienta: traktowane jak 504 (czas) albo 0 (brak odpowiedzi)
    throw new AnalyzerHttpError(failure.code === 'ECONNABORTED' || failure.code === 'ETIMEDOUT' ? 504 : 0);
  }
};
