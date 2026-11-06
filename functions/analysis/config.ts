import { defineBoolean, defineInt, defineString } from 'firebase-functions/params';

/** Adres usługi analizującej (Cloud Run). Pusty = usługa nie jest wdrożona. Inny dla projektu testowego i produkcji. */
export const ANALYZER_URL = defineString('ANALYZER_URL', { default: '' });

/** Dzienny limit analiz (D2). Niski na start; limit sprawdza `analyzeTender`, a licznik zwiększa `runAnalysis`. */
export const ANALYSIS_DAILY_LIMIT = defineInt('ANALYSIS_DAILY_LIMIT', { default: 10 });

/** Wyłącznik awaryjny: `false` zatrzymuje nowe analizy bez wdrażania frontu. Domyślnie wyłączone do czasu bramek z planu. */
export const ANALYSIS_ENABLED = defineBoolean('ANALYSIS_ENABLED', { default: false });

/** Ile minut od ostatniego pliku dokumentacja musi się nie zmieniać, zanim ruszy analiza (D13, sekcja 3.6 B). */
export const QUIET_MINUTES = defineInt('QUIET_MINUTES', { default: 60 });
