import { MAX_UPLOAD_FILES, newUploadId, uploadPath, validateUploadSelection } from './analysisUpload';

const file = (name: string, size = 10, webkitRelativePath = '') => ({ name, size, webkitRelativePath });

describe('uploadPath', () => {
    it('wybór plików: sama nazwa', () => expect(uploadPath(file('OPZ.pdf'))).toBe('OPZ.pdf'));
    it('wybór folderu: odcina folder główny, zachowuje podfoldery', () =>
        expect(uploadPath(file('f.xlsx', 1, 'Paczka/Część 1/f.xlsx'))).toBe('Część 1/f.xlsx'));
    it('usuwa .. i ukośniki wiodące', () => expect(uploadPath(file('x.pdf', 1, 'P/../../x.pdf'))).toBe('x.pdf'));
});

describe('validateUploadSelection', () => {
    it('poprawny wybór', () => expect(validateUploadSelection([file('a.pdf'), file('b.docx')])).toBeNull());
    it('pusty wybór', () => expect(validateUploadSelection([])).toMatch(/Nie wybrano/));
    it('za dużo plików', () =>
        expect(validateUploadSelection(Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, i) => file(`f${i}.pdf`)))).toMatch(/Za dużo/));
    it('plik ponad 50 MB i pusty', () => {
        expect(validateUploadSelection([file('duzy.pdf', 51 * 1024 * 1024)])).toMatch(/50 MB/);
        expect(validateUploadSelection([file('pusty.pdf', 0)])).toMatch(/pusty/);
    });
    it('powtórzona ścieżka', () => expect(validateUploadSelection([file('a.pdf'), file('a.pdf')])).toMatch(/Powtórzona/));
});

describe('newUploadId', () => {
    // jsdom nie ma Web Crypto, przeglądarka ma
    beforeAll(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true });
    });
    it('ma format akceptowany przez serwer', () => expect(newUploadId()).toMatch(/^[A-Za-z0-9_-]{6,64}$/));
});
