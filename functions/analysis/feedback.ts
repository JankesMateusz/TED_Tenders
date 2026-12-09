import { FieldValue, Firestore, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, requireRole } from '../access';
import { AnalysisItem } from './analysisMapper';

/**
 * Oceny wyników analizy wystawiane przez ludzi (materiał do poprawiania kodu i promptu silnika).
 *
 * Kolekcja `analysisFeedback` jest BEZ TTL, bo `analyses` i `tenders` wygasają po 30 dniach, a ocena ma przetrwać.
 * Dlatego wpis zawiera migawkę tego, co oceniano (werdykt, pozycje, wersje silnika), i metadane przetargu.
 * Jeden wpis na parę (przetarg, osoba), więc kilka osób może ocenić ten sam wynik. Zapis tylko z serwera
 * (reguły: odczyt i zapis z klienta zabroniony), odczyt własnego wpisu przez `getAnalysisFeedback`.
 */
export const FEEDBACK_COLLECTION = 'analysisFeedback';

export const VERDICT_RATINGS = ['ok', 'too_lenient', 'too_strict'] as const;
export const ITEM_RATINGS = ['ok', 'wrong', 'wrong_qty'] as const;
export type VerdictRating = typeof VERDICT_RATINGS[number];
export type ItemRating = typeof ITEM_RATINGS[number];

export const MAX_NOTE_CHARS = 5000;
export const MAX_MISSING = 50;
const MAX_CATEGORY_CHARS = 60;
const MAX_DESCRIPTION_CHARS = 500;

export interface MissingItem {
  category: string;
  quantity: number | null;
  description: string;
}

/** Ocena po walidacji; `itemRatings` odnoszą się do indeksów `result.items` w ocenianym wyniku. */
export interface FeedbackInput {
  verdictRating: VerdictRating | null;
  itemRatings: { index: number; rating: ItemRating }[];
  missing: MissingItem[];
  note: string;
}

type Db = Firestore;
const dbOf = (): Db => getFirestore();

export const feedbackId = (docId: string, uid: string): string => `${docId}__${uid}`;

const invalid = (message: string): HttpsError => new HttpsError('invalid-argument', message);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const validDocId = (docId: unknown): docId is string => typeof docId === 'string' && docId !== '' && !docId.includes('/');

/** Walidacja i normalizacja danych z klienta; nie ufa niczemu, co przyszło z przeglądarki. */
export const parseFeedbackInput = (data: unknown): FeedbackInput => {
  if (!isRecord(data)) throw invalid('Brak danych oceny.');

  const rawVerdict = data.verdictRating ?? null;
  if (rawVerdict !== null && !(VERDICT_RATINGS as readonly unknown[]).includes(rawVerdict)) throw invalid('Nieprawidłowa ocena werdyktu.');

  const rawItems = data.itemRatings ?? [];
  if (!Array.isArray(rawItems)) throw invalid('Nieprawidłowe oceny pozycji.');
  const seen = new Set<number>();
  const itemRatings = rawItems.map((entry) => {
    if (!isRecord(entry) || !Number.isInteger(entry.index) || (entry.index as number) < 0) throw invalid('Nieprawidłowy numer pozycji.');
    if (!(ITEM_RATINGS as readonly unknown[]).includes(entry.rating)) throw invalid('Nieprawidłowa ocena pozycji.');
    const index = entry.index as number;
    if (seen.has(index)) throw invalid('Pozycja oceniona więcej niż raz.');
    seen.add(index);
    return { index, rating: entry.rating as ItemRating };
  });

  const rawMissing = data.missing ?? [];
  if (!Array.isArray(rawMissing) || rawMissing.length > MAX_MISSING) throw invalid(`Lista brakujących pozycji może mieć do ${MAX_MISSING} wpisów.`);
  const missing = rawMissing.map((entry): MissingItem => {
    if (!isRecord(entry)) throw invalid('Nieprawidłowa brakująca pozycja.');
    const category = typeof entry.category === 'string' ? entry.category.trim() : '';
    if (!category || category.length > MAX_CATEGORY_CHARS) throw invalid('Brakująca pozycja wymaga kategorii (do 60 znaków).');
    const description = typeof entry.description === 'string' ? entry.description.trim() : '';
    if (description.length > MAX_DESCRIPTION_CHARS) throw invalid('Opis brakującej pozycji jest za długi (do 500 znaków).');
    const quantity = entry.quantity ?? null;
    if (quantity !== null && !(typeof quantity === 'number' && Number.isFinite(quantity) && quantity >= 0)) throw invalid('Nieprawidłowa ilość brakującej pozycji.');
    return { category, quantity, description };
  });

  const note = data.note === undefined || data.note === null ? '' : data.note;
  if (typeof note !== 'string' || note.length > MAX_NOTE_CHARS) throw invalid(`Notatka może mieć do ${MAX_NOTE_CHARS} znaków.`);

  const trimmed = note.trim();
  if (rawVerdict === null && itemRatings.length === 0 && missing.length === 0 && !trimmed) throw invalid('Ocena jest pusta.');
  return { verdictRating: rawVerdict as VerdictRating | null, itemRatings, missing, note: trimmed };
};

const itemSnapshot = (item: AnalysisItem, rating: ItemRating | null) => ({
  category: item.category, name: item.name ?? null, quantity: item.quantity ?? null, part: item.part ?? null,
  option: Boolean(item.option), bundled: Boolean(item.bundled), sourceFile: item.sourceFile ?? null, rating,
});

export interface SaveFeedbackArgs {
  docId: string;
  uid: string;
  email: string;
  input: FeedbackInput;
  now?: Date;
}

/**
 * Zapisuje (lub nadpisuje własną) ocenę wyniku analizy. Migawkę werdyktu i pozycji bierze z `analyses/{docId}`
 * na serwerze, więc wpis opisuje dokładnie ten wynik, który widział oceniający.
 */
export const saveFeedback = async ({ docId, uid, email, input, now = new Date() }: SaveFeedbackArgs, db: Db = dbOf()): Promise<{ revision: number }> => {
  const [analysisSnap, tenderSnap] = await Promise.all([db.doc(`analyses/${docId}`).get(), db.doc(`tenders/${docId}`).get()]);
  const analysis = analysisSnap.data();
  if (!analysis || analysis.status !== 'done' || !analysis.result) {
    throw new HttpsError('failed-precondition', 'Ten przetarg nie ma zakończonej analizy do oceny.');
  }
  const items: AnalysisItem[] = Array.isArray(analysis.result.items) ? analysis.result.items : [];
  if (input.itemRatings.some(({ index }) => index >= items.length)) throw invalid('Ocena dotyczy pozycji, której nie ma w wyniku (wynik mógł się zmienić).');

  const ratingByIndex = new Map(input.itemRatings.map(({ index, rating }) => [index, rating]));
  const tender = tenderSnap.data();
  const ref = db.doc(`${FEEDBACK_COLLECTION}/${feedbackId(docId, uid)}`);
  const at = Timestamp.fromDate(now);

  const revision = await db.runTransaction(async (tx) => {
    const existing = (await tx.get(ref)).data();
    const next = (typeof existing?.revision === 'number' ? existing.revision : 0) + 1;
    tx.set(ref, {
      docId, uid, email,
      createdAt: existing?.createdAt ?? at, updatedAt: at, revision: next,
      verdictRating: input.verdictRating,
      items: items.map((item, index) => itemSnapshot(item, ratingByIndex.get(index) ?? null)),
      missing: input.missing,
      note: input.note,
      // Migawka tego, co oceniano: po ponownej analizie wynik się zmienia, a ocena ma dalej wskazywać swój
      verdict: analysis.result.verdict ?? null,
      reasons: Array.isArray(analysis.result.reasons) ? analysis.result.reasons : [],
      runId: analysis.runId ?? null,
      analysisFinishedAt: analysis.finishedAt ?? null,
      engine: {
        engineVersion: analysis.engine?.engineVersion ?? null, promptVersion: analysis.engine?.promptVersion ?? null,
        model: analysis.engine?.model ?? null,
      },
      documents: { sourceUrl: analysis.documents?.sourceUrl ?? null, platform: analysis.documents?.platform ?? null },
      uploaded: Boolean(analysis.upload),
      // Metadane przetargu (przetarg i analiza wygasają, a wpis zostaje)
      tender: {
        source: analysis.source ?? tender?.source ?? null,
        publicationNumber: analysis.publicationNumber ?? tender?.publicationNumber ?? null,
        title: tender?.title ?? null, buyerName: tender?.buyerName ?? null, link: tender?.link ?? null,
      },
      serverUpdatedAt: FieldValue.serverTimestamp(),
    });
    return next;
  });
  return { revision };
};

export interface StoredFeedback {
  docId: string;
  verdictRating: VerdictRating | null;
  itemRatings: { index: number; rating: ItemRating }[];
  missing: MissingItem[];
  note: string;
  updatedAt: string | null;
  runId: string | null;
  verdict: string | null;
  revision: number;
}

/** Własna ocena oceniającego do wypełnienia formularza; null, gdy jej nie ma. Pola wewnętrzne nie wychodzą do klienta. */
export const getOwnFeedback = async (docId: string, uid: string, db: Db = dbOf()): Promise<StoredFeedback | null> => {
  const data = (await db.doc(`${FEEDBACK_COLLECTION}/${feedbackId(docId, uid)}`).get()).data();
  if (!data) return null;
  const items: { rating: ItemRating | null }[] = Array.isArray(data.items) ? data.items : [];
  return {
    docId,
    verdictRating: data.verdictRating ?? null,
    itemRatings: items.flatMap((item, index) => (item.rating ? [{ index, rating: item.rating }] : [])),
    missing: Array.isArray(data.missing) ? data.missing : [],
    note: typeof data.note === 'string' ? data.note : '',
    updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : null,
    runId: data.runId ?? null,
    verdict: data.verdict ?? null,
    revision: typeof data.revision === 'number' ? data.revision : 1,
  };
};

export const saveAnalysisFeedback = onCall<{ docId?: string } & Record<string, unknown>>({ region: REGION, timeoutSeconds: 30 }, async (request) => {
  const uid = requireRole(request);
  if (!validDocId(request.data?.docId)) throw invalid('Brak identyfikatora przetargu.');
  const email = typeof request.auth?.token.email === 'string' ? request.auth.token.email : 'Gość';
  return saveFeedback({ docId: request.data.docId, uid, email, input: parseFeedbackInput(request.data) });
});

export const getAnalysisFeedback = onCall<{ docId?: string }>({ region: REGION, timeoutSeconds: 30 }, async (request) => {
  const uid = requireRole(request);
  if (!validDocId(request.data?.docId)) throw invalid('Brak identyfikatora przetargu.');
  return { feedback: await getOwnFeedback(request.data.docId, uid) };
});
