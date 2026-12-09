/** Limity zgodne z `functions/analysis/uploads.ts` i `storage.rules`. */
export const MAX_UPLOAD_FILES = 200;
export const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024;

export interface UploadCandidate {
    name: string;
    size: number;
    /** `webkitRelativePath` przy wyborze folderu (zaczyna się od nazwy folderu), pusty przy wyborze plików. */
    webkitRelativePath?: string;
}

/**
 * Ścieżka pliku w paczce: struktura folderów jak na platformie (numery części bywają tylko w nazwie folderu).
 * Przy wyborze folderu odcina nazwę folderu głównego, usuwa `..`, ukośniki wiodące i odwrotne.
 */
export const uploadPath = (file: UploadCandidate): string => {
    const raw = file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name;
    const parts = raw.replace(/\\/g, '/').split('/').filter((part) => part !== '' && part !== '.' && part !== '..');
    return parts.join('/') || file.name;
};

/** Komunikat po polsku albo null, gdy wybór jest poprawny. Sprawdza też powtórzone ścieżki. */
export const validateUploadSelection = (files: UploadCandidate[]): string | null => {
    if (files.length === 0) return 'Nie wybrano plików.';
    if (files.length > MAX_UPLOAD_FILES) return `Za dużo plików (maksymalnie ${MAX_UPLOAD_FILES}).`;
    const tooBig = files.find((file) => file.size > MAX_UPLOAD_FILE_BYTES);
    if (tooBig) return `Plik „${tooBig.name}" przekracza limit 50 MB.`;
    const empty = files.find((file) => file.size === 0);
    if (empty) return `Plik „${empty.name}" jest pusty.`;
    const seen = new Set<string>();
    for (const file of files) {
        const path = uploadPath(file);
        if (seen.has(path)) return `Powtórzona ścieżka pliku: „${path}".`;
        seen.add(path);
    }
    return null;
};

/** Identyfikator jednego wgrania (6-64 znaków `A-Za-z0-9_-`, jak wymaga `analyzeUploadedFiles`). */
export const newUploadId = (): string => {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};
