import {
    Timestamp,
    Unsubscribe,
    addDoc,
    collection,
    deleteDoc,
    deleteField,
    doc,
    getDocs,
    limit,
    onSnapshot,
    orderBy,
    query,
    serverTimestamp,
    setDoc,
    updateDoc,
    where
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { ref as storageRef, uploadBytes } from 'firebase/storage';
import { db, functions, storage } from '../firebase';
import { newUploadId, uploadPath } from './analysisUpload';
import { Tender } from '../types/Tender';
import { TenderStatus } from '../types/TenderStatus';
import { TenderLabel } from '../types/TenderLabel';
import { RefreshLogEntry } from './refreshPlan';
import { TenderComment } from '../types/TenderComment';
import { FeedbackInput, StoredFeedback } from '../types/AnalysisFeedback';
import { parseDate, toDayString } from './dateUtils';
import { AdvertiserDecisions, isAdvertiserDecision } from './advertisers';
import { commentFromDoc, favoriteFromDoc, favoriteToDoc, tenderFromDoc } from './tenderMapping';

export interface RefreshResult {
    date: string;
    fetched: Record<string, number>;
    created: Record<string, number>;
    existing: number;
    /** Źródła, które nie odpowiedziały (przetargi z pozostałych zostały zapisane). */
    errors: string[];
    /** Źródła pominięte przez serwer, bo były pobierane przed chwilą (Baza Konkurencyjności). */
    skipped?: string[];
}

const refreshTendersCallable = httpsCallable<{ date: string; sources?: string[] }, RefreshResult>(functions, 'refreshTenders');

/**
 * Prosi serwer o pobranie przetargów z danego dnia (RRRR-MM-DD) i dopisanie nowych do bazy. Bez `sources`
 * serwer odświeża TED i eZamówienia; Bazę Konkurencyjności trzeba poprosić jawnie (pobieramy ją rzadko).
 */
export const refreshTendersForDay = async (day: string, sources?: string[]): Promise<RefreshResult> =>
    (await refreshTendersCallable(sources ? { date: day, sources } : { date: day })).data;

/** Wpisy dziennika odświeżeń (które dni były już pobrane) dla dni z podanego zakresu, kluczem jest dzień. */
export const fetchRefreshLog = async (startDay: string, endDay: string): Promise<Record<string, RefreshLogEntry>> => {
    const snapshot = await getDocs(
        query(collection(db, 'refreshLog'), where('day', '>=', startDay), where('day', '<=', endDay))
    );
    const log: Record<string, RefreshLogEntry> = {};
    snapshot.forEach((doc) => {
        log[doc.data().day] = { complete: doc.data().complete === true };
    });
    return log;
};

/**
 * Nasłuchuje czasu ostatniego udanego odświeżenia (przez kogokolwiek). `null`, gdy w dzienniku nie ma
 * jeszcze wpisów (wpisy wygasają po miesiącu).
 */
export const subscribeToLastRefresh = (
    onData: (refreshedAt: Date | null) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        query(collection(db, 'refreshLog'), orderBy('refreshedAt', 'desc'), limit(1)),
        (snapshot) => onData(snapshot.empty ? null : snapshot.docs[0].data().refreshedAt.toDate()),
        onError
    );

/**
 * Nasłuchuje przetargów opublikowanych w podanym zakresie dni (włącznie). Zmiany, także od innych
 * użytkowników, trafiają do `onData` na bieżąco.
 */
export const subscribeToTenders = (
    startDay: string,
    endDay: string,
    onData: (tenders: Tender[]) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        query(collection(db, 'tenders'), where('publicationDate', '>=', startDay), where('publicationDate', '<=', endDay)),
        (snapshot) => onData(snapshot.docs.map((doc) => tenderFromDoc(doc.data(), doc.id))),
        onError
    );

/**
 * Ustawia wspólny status przetargu albo (dla `null`) go zdejmuje. Reguły wymagają, by autorem był
 * zalogowany użytkownik, a czas pochodził z serwera.
 */
export const setTenderStatus = async (
    tenderId: string,
    status: TenderStatus | null,
    user: { uid: string; email: string | null }
): Promise<void> => {
    const ref = doc(db, 'tenders', tenderId);
    if (status === null) {
        await updateDoc(ref, {
            status: deleteField(),
            statusBy: deleteField(),
            statusByEmail: deleteField(),
            statusAt: deleteField()
        });
        return;
    }
    await updateDoc(ref, {
        status,
        statusBy: user.uid,
        statusByEmail: user.email,
        statusAt: serverTimestamp()
    });
};

/**
 * Ustawia wspólne etykiety przetargu; pusta lista zdejmuje je wszystkie. Reguły wymagają, by autorem był
 * zalogowany użytkownik, a czas pochodził z serwera.
 */
export const setTenderLabels = async (
    tenderId: string,
    labels: TenderLabel[],
    user: { uid: string; email: string | null }
): Promise<void> => {
    const ref = doc(db, 'tenders', tenderId);
    if (labels.length === 0) {
        await updateDoc(ref, {
            labels: deleteField(),
            labelsBy: deleteField(),
            labelsByEmail: deleteField(),
            labelsAt: deleteField()
        });
        return;
    }
    await updateDoc(ref, {
        labels,
        labelsBy: user.uid,
        labelsByEmail: user.email,
        labelsAt: serverTimestamp()
    });
};

/** Nasłuchuje ręcznych decyzji o zamawiających (kolekcja `advertisers`, identyfikatorem jest NIP). */
export const subscribeToAdvertiserDecisions = (
    onData: (decisions: AdvertiserDecisions) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        collection(db, 'advertisers'),
        (snapshot) => {
            const decisions: AdvertiserDecisions = {};
            snapshot.forEach((advertiser) => {
                const { decision } = advertiser.data();
                if (isAdvertiserDecision(decision)) decisions[advertiser.id] = decision;
            });
            onData(decisions);
        },
        onError
    );

/** Zapisuje decyzję o zamawiającym. Reguły wymagają autora i e-maila zgodnych z kontem oraz czasu serwera. */
export const setAdvertiserDecision = (
    nip: string,
    name: string,
    decision: 'hidden' | 'visible',
    user: { uid: string; email: string | null }
): Promise<void> =>
    setDoc(doc(db, 'advertisers', nip), {
        decision,
        // Reguły dopuszczają najwyżej 300 znaków nazwy
        name: name.slice(0, 300),
        updatedBy: user.uid,
        updatedByEmail: user.email,
        updatedAt: serverTimestamp()
    });

/** Nasłuchuje gwiazdek użytkownika (kopii przetargów bez ograniczenia czasowego). */
export const subscribeToFavorites = (
    uid: string,
    onData: (tenders: Tender[]) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        collection(db, 'users', uid, 'favorites'),
        (snapshot) => onData(snapshot.docs.map((favorite) => favoriteFromDoc(favorite.data(), favorite.id))),
        onError
    );

export const addFavorite = (uid: string, tender: Tender): Promise<void> =>
    setDoc(doc(db, 'users', uid, 'favorites', tender.id), { ...favoriteToDoc(tender), savedAt: serverTimestamp() });

export const removeFavorite = (uid: string, tenderId: string): Promise<void> =>
    deleteDoc(doc(db, 'users', uid, 'favorites', tenderId));

/** Komentarz wygasa po miesiącu, razem z przetargiem (reguły dopuszczają najwyżej 31 dni). */
const COMMENT_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Nasłuchuje komentarzy do przetargów opublikowanych w podanym zakresie dni (włącznie), tym samym
 * zapytaniem po dacie co przetargi, więc jeden nasłuch obejmuje wszystkie karty.
 */
export const subscribeToComments = (
    startDay: string,
    endDay: string,
    onData: (comments: TenderComment[]) => void,
    onError: (error: Error) => void
): Unsubscribe =>
    onSnapshot(
        query(collection(db, 'comments'), where('publicationDate', '>=', startDay), where('publicationDate', '<=', endDay)),
        (snapshot) => onData(snapshot.docs.map((comment) => commentFromDoc(comment.data(), comment.id))),
        onError
    );

/**
 * Dodaje komentarz do przetargu. Reguły wymagają autora i e-maila zgodnych z kontem, czasu serwera
 * oraz daty publikacji identycznej jak w przetargu (stąd przeliczenie z formatu interfejsu).
 */
export const addComment = async (
    tender: Tender,
    text: string,
    user: { uid: string; email: string | null }
): Promise<void> => {
    await addDoc(collection(db, 'comments'), {
        tenderId: tender.id,
        publicationDate: toDayString(parseDate(tender.publicationDate)),
        text,
        authorUid: user.uid,
        authorEmail: user.email,
        createdAt: serverTimestamp(),
        expireAt: Timestamp.fromMillis(Date.now() + COMMENT_TTL_DAYS * DAY_MS)
    });
};

export const deleteComment = (commentId: string): Promise<void> => deleteDoc(doc(db, 'comments', commentId));

export interface CheckDocsResult {
    state: 'none' | 'available' | 'unsupported' | 'profile' | 'error' | 'pending';
    /** Sprawdzono przed chwilą, więc zwrócono zapisany stan bez pytania platformy. */
    skipped?: 'recent';
}

const checkDocsNowCallable = httpsCallable<{ docId: string }, CheckDocsResult>(functions, 'checkDocsNow');

/** „Sprawdź teraz": serwer od razu pyta platformę o listę plików (tylko konta z rolą, nie sesje anonimowe). */
export const checkDocsNow = async (docId: string): Promise<CheckDocsResult> => (await checkDocsNowCallable({ docId })).data;

/** Nasłuch pełnego wyniku analizy; używać tylko przy otwartym oknie oceny (każdy odczyt kosztuje). */
export const subscribeAnalysis = (
    docId: string,
    onData: (data: Record<string, any> | undefined) => void,
    onError: (error: Error) => void
): Unsubscribe => onSnapshot(doc(db, 'analyses', docId), (snapshot) => onData(snapshot.data()), onError);

export interface AnalyzeResult {
    state: 'queued' | 'already-running' | 'waiting' | 'exists';
    runId?: string;
    nextCheckAt?: string;
}

export interface AnalyzeOptions {
    /** Ponowna analiza mimo istniejącego wyniku (usługa pominie model, jeśli dokumentacja się nie zmieniła). */
    force?: boolean;
    /** Nie czekaj, aż zamawiający skończy dodawać pliki; wynik dostanie ostrzeżenie o możliwej niepełności. */
    skipQuiet?: boolean;
}

const analyzeTenderCallable = httpsCallable<{ docId: string } & AnalyzeOptions, AnalyzeResult>(functions, 'analyzeTender');
const cancelAnalysisWaitCallable = httpsCallable<{ docId: string }, { cancelled: boolean }>(functions, 'cancelAnalysisWait');

/** „Analizuj": zleca analizę dokumentacji (tylko konta z rolą). Wynik trafia na kartę przez nasłuch bazy. */
export const analyzeTender = async (docId: string, options: AnalyzeOptions = {}): Promise<AnalyzeResult> =>
    (await analyzeTenderCallable({ docId, ...options })).data;

/** „Przestań czekać" na dokumenty. */
export const cancelAnalysisWait = async (docId: string): Promise<boolean> => (await cancelAnalysisWaitCallable({ docId })).data.cancelled;

const saveAnalysisFeedbackCallable = httpsCallable<{ docId: string } & FeedbackInput, { revision: number }>(functions, 'saveAnalysisFeedback');
const getAnalysisFeedbackCallable = httpsCallable<{ docId: string }, { feedback: StoredFeedback | null }>(functions, 'getAnalysisFeedback');

/** Zapisuje (nadpisuje własną) ocenę wyniku analizy; materiał do poprawiania silnika i promptu. */
export const saveAnalysisFeedback = async (docId: string, input: FeedbackInput): Promise<number> =>
    (await saveAnalysisFeedbackCallable({ docId, ...input })).data.revision;

/** Własna zapisana ocena wyniku analizy albo null. */
export const getAnalysisFeedback = async (docId: string): Promise<StoredFeedback | null> =>
    (await getAnalysisFeedbackCallable({ docId })).data.feedback;

const analyzeUploadedFilesCallable = httpsCallable<{ docId: string; uploadId: string }, AnalyzeResult>(functions, 'analyzeUploadedFiles');

/**
 * Ręczne wgranie dokumentacji: pliki idą do Storage (`analysis-uploads/{docId}/{uploadId}/...`), potem serwer
 * zleca analizę z tych plików. Pliki wgrywamy po kolei (prosty postęp, mały szczyt pamięci).
 */
export const uploadAndAnalyze = async (
    docId: string,
    files: File[],
    onProgress: (done: number, total: number) => void = () => undefined
): Promise<AnalyzeResult> => {
    const uploadId = newUploadId();
    onProgress(0, files.length);
    for (let index = 0; index < files.length; index++) {
        const file = files[index];
        await uploadBytes(storageRef(storage, `analysis-uploads/${docId}/${uploadId}/${uploadPath(file)}`), file);
        onProgress(index + 1, files.length);
    }
    return (await analyzeUploadedFilesCallable({ docId, uploadId })).data;
};
