import { TenderComment } from '../types/TenderComment';

/** Ile najnowszych komentarzy trzymamy pod dzwonkiem (limit kosztu odczytu). */
export const MAX_NOTIFICATIONS = 30;

/** Komentarze innych osób, od najnowszego. */
export const othersComments = (comments: TenderComment[], ownUid: string): TenderComment[] =>
    comments.filter((c) => c.authorUid !== ownUid).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

/** Nowsze niż ostatnie otwarcie dzwonka. Bez punktu odniesienia (jeszcze nie wczytany) nic nie jest nowe. */
export const isUnread = (comment: TenderComment, readAt: Date | null): boolean =>
    readAt !== null && comment.createdAt.getTime() > readAt.getTime();

/** Tytuł karty przeglądarki z liczbą nieprzeczytanych, np. „(2) Zamówienia TED”. */
export const titleWithCount = (title: string, count: number): string => (count > 0 ? `(${count}) ${title}` : title);
