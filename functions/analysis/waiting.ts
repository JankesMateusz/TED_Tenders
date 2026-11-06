import { toWarsaw } from '../tenders/dates';
import { clampToWindow, nextWorkingDay, warsawWallClockToUtc } from './docsCheck/schedule';

/**
 * Czysta logika czekania na dokumentację (plan 3.6): warunek spokoju i terminy kontroli po analizie.
 * Nic tu nie dotyka Firestore ani sieci.
 */

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** Ogłoszenie starsze niż to uznajemy za „spokojne" od razu: późniejsze zmiany to już sprostowania, nie pierwsza publikacja. */
export const SETTLED_AFTER_MS = 24 * HOUR_MS;
/** Kontrola po analizie dotyczy wyników z pierwszych 48 h od publikacji ogłoszenia. */
export const STALE_CHECK_WINDOW_MS = 48 * HOUR_MS;

/**
 * Znacznik czasu z platformy. Wartości ze strefą (`Z`, `+01:00`) parsujemy wprost, a bez strefy
 * (np. `2026-11-09T09:30:00` z platformazakupowa.pl) traktujemy jako czas polski.
 */
export const parsePlatformTime = (value: string | undefined | null): Date | null => {
  if (!value) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    const parsed = new Date(value.replace(/(\.\d{3})\d+/, '$1'));
    return isNaN(parsed.getTime()) ? null : parsed;
  }
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return null;
  const [, day, hour, minute] = match;
  const base = warsawWallClockToUtc(day, Number(hour));
  return new Date(base.getTime() + Number(minute) * MINUTE_MS);
};

export interface QuietInput {
  files: { publishedAt?: string }[];
  fingerprint: string;
  /** Odcisk z poprzedniego sprawdzenia (platformy bez dat plików). */
  lastFingerprint?: string | null;
  noticePublishedAt?: string;
  now: Date;
  quietMinutes: number;
}

export type QuietVerdict = { quiet: true } | { quiet: false; nextCheckAt: Date };

/** Czy zestaw plików przestał się zmieniać (plan 3.6 B). */
export const evaluateQuiet = (input: QuietInput): QuietVerdict => {
  const { now, quietMinutes } = input;
  const notice = parsePlatformTime(input.noticePublishedAt);
  if (notice && now.getTime() - notice.getTime() > SETTLED_AFTER_MS) return { quiet: true };

  const dates = input.files.map((file) => parsePlatformTime(file.publishedAt)).filter((date): date is Date => date !== null);
  if (dates.length > 0) {
    const newest = Math.max(...dates.map((date) => date.getTime()));
    const readyAt = newest + quietMinutes * MINUTE_MS;
    return now.getTime() >= readyAt ? { quiet: true } : { quiet: false, nextCheckAt: clampToWindow(new Date(readyAt)) };
  }

  // Bez dat plików: dwa kolejne sprawdzenia muszą dać ten sam odcisk
  if (input.lastFingerprint && input.lastFingerprint === input.fingerprint) return { quiet: true };
  return { quiet: false, nextCheckAt: clampToWindow(new Date(now.getTime() + quietMinutes * MINUTE_MS)) };
};

/** Czy kontrolować dokumentację po analizie: tylko gdy ogłoszenie jest świeże (do 48 h). */
export const shouldScheduleStaleCheck = (noticePublishedAt: string | undefined, now: Date): boolean => {
  const notice = parsePlatformTime(noticePublishedAt);
  return notice !== null && now.getTime() - notice.getTime() < STALE_CHECK_WINDOW_MS;
};

/** Kontrola po analizie: następny dzień roboczy o 9:00. */
export const staleCheckTime = (now: Date): Date => warsawWallClockToUtc(nextWorkingDay(toWarsaw(now.toISOString())!.date), 9);

/** Zmiana listy plików między analizą a kontrolą: dodane, usunięte i podmienione (po ścieżce). */
export const changedPaths = (before: string[], after: string[]): string[] => {
  const was = new Set(before);
  const is = new Set(after);
  return [...after.filter((path) => !was.has(path)), ...before.filter((path) => !is.has(path))];
};
