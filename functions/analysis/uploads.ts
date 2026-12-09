import { HttpsError } from 'firebase-functions/v2/https';
import type { UploadedFiles } from './analysisFlow';

/** Ścieżka w Storage: `analysis-uploads/{docId}/{uploadId}/{ścieżka pliku jak na platformie}`. */
export const UPLOAD_PREFIX = 'analysis-uploads';
/** Zgodne z limitem manifestu silnika (`MAX_FILES`) i regułami `storage.rules` (50 MB na plik). */
export const MAX_UPLOAD_FILES = 200;
export const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024;

/** Lista obiektów Storage → pliki manifestu. Pomija „foldery" (nazwy kończące się `/`) i pliki puste. */
export const toUploadedFiles = (
  uploadId: string, bucket: string, docId: string, objects: { name: string; size: number }[],
): UploadedFiles => {
  const prefix = `${UPLOAD_PREFIX}/${docId}/${uploadId}/`;
  const files = objects
    .filter((object) => object.name.startsWith(prefix) && !object.name.endsWith('/') && object.size > 0)
    .map((object) => ({ path: object.name.slice(prefix.length), gcsUri: `gs://${bucket}/${object.name}`, bytes: object.size }))
    .sort((a, b) => a.path.localeCompare(b.path));
  if (files.length === 0) throw new HttpsError('failed-precondition', 'Nie znaleziono wgranych plików.');
  if (files.length > MAX_UPLOAD_FILES) throw new HttpsError('invalid-argument', `Za dużo plików (maksymalnie ${MAX_UPLOAD_FILES}).`);
  if (files.some((file) => file.bytes > MAX_UPLOAD_FILE_BYTES)) throw new HttpsError('invalid-argument', 'Plik przekracza limit 50 MB.');
  return { uploadId, files };
};
