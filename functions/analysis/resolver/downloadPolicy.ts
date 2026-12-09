import { Platform } from './types';

/**
 * Polityka pobierania plików z platform (decyzja: pobieramy automatycznie tylko z platform, które tego wprost nie zabraniają).
 *
 * - `auto`: analiza pobiera pliki sama.
 * - `manual`: pliki można wylistować (adapter), ale ich nie pobieramy; użytkownik pobiera je ze strony postępowania
 *   i wgrywa ręcznie.
 *
 * `Record<Platform, …>` wymusza decyzję dla każdej nowej platformy: dodanie adaptera bez wpisu tutaj się nie skompiluje.
 * Wpis `auto` dodajemy dopiero po przeczytaniu regulaminu i `robots.txt` danej platformy oraz sprawdzeniu pobrania na żywo
 * (patrz docs/platformy.md, sekcja 4.6).
 */
export type DownloadPolicy = 'auto' | 'manual';

export const DOWNLOAD_POLICY: Record<Platform, DownloadPolicy> = {
  // Brak zakazu, pobranie sprawdzone na żywo
  ezamowienia: 'auto',
  // Regulamin zabrania zautomatyzowanego pobierania treści i załączników (§ 3 ust. 7, § 5 ust. 4)
  platformazakupowa: 'manual',
  // Regulamin milczy o botach, ale robots.txt zabrania /DocumentService i /zalaczniki/ (adresów samych plików)
  logintrade: 'manual',
  // Brak regulaminu i robots.txt; tokeny pobrania są związane z sesją, więc obecny przepływ (lista osobno, pobranie osobno) nie zadziała
  ezamawiajacy: 'manual',
  // robots.txt pozwala (`Allow: /`), ale regulaminu nie czytano
  epropublico: 'manual',
  // Warunków Bazy Konkurencyjności nie badano
  bazakonkurencyjnosci: 'manual',
  // Adresu pobierania nie ustalono
  sidaspzp: 'manual',
};

/** Nieznana platforma (np. ręczne wgranie) nie jest tu oceniana; dla platformy spoza tabeli bezpieczniej nie pobierać. */
export const downloadPolicyOf = (platform: string): DownloadPolicy => DOWNLOAD_POLICY[platform as Platform] ?? 'manual';
