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

/** Klient prywatnej usługi Cloud Run: ID token z audience równym adresowi usługi. */
export const createAnalyzer = (baseUrl: string): Analyze => async (request) => {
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
