import { Analysis, AnalysisItem, AnalysisResult } from '../types/Analysis';
import {
    analysisFromDoc, confidenceLabel, coverageNotes, fileUrl, isBelowThreshold, itemFlags, itemsForReport, statusIndexFromKey
} from './analysisDetails';

const ts = (date: Date) => ({ toDate: () => date });
const WHEN = new Date(2026, 10, 9, 10, 42);

const item = (extra: Partial<AnalysisItem> = {}): AnalysisItem => ({
    category: 'LAPTOP', name: 'Laptop 15,6"', quantity: 40, part: '1', threshold: 10, bundled: false, option: false,
    quantityConflict: false, sourceFile: 'OPZ.pdf', quote: 'dostawa 40 szt.', location: null, confidence: 'WYSOKA', ...extra
});

const emptyCoverage = { unreadable: [], partial: [], skippedByName: [], archiveProblems: [], truncated: [], keywordHits: [], missingInputs: [] };
const result = (extra: Partial<AnalysisResult> = {}): AnalysisResult => ({
    verdict: 'WPISAĆ', reasons: [], procedureType: null, acquisitionForm: null, items: [], files: [], warnings: [], coverage: emptyCoverage, ...extra
});

describe('analysisFromDoc', () => {
    const doc = {
        status: 'done', requestedByEmail: 'anna@example.com', requestedAt: ts(WHEN), finishedAt: ts(WHEN), documentsMaybeIncomplete: true,
        stale: { detectedAt: ts(WHEN), changedFiles: ['Zmiana SWZ.pdf'] },
        documents: {
            platform: 'ezamowienia', sourceUrl: 'https://ezamowienia.gov.pl/x',
            files: [{ path: 'OPZ.pdf', url: 'https://ezamowienia.gov.pl/f/1', status: 'ok', bytes: 10 }],
            excluded: [{ name: 'SWZ_stara.pdf', reason: 'deleted' }]
        },
        result: {
            verdict: 'WPISAĆ', reasons: ['LAPTOP: 40 szt.'], procedureType: 'PRZETARG', acquisitionForm: 'ZAKUP',
            items: [{ category: 'LAPTOP', name: 'Laptop', quantity: 40, part: '1', threshold: 10, bundled: false, option: false, quantityConflict: false, sourceFile: 'OPZ.pdf', quote: 'q', location: null, confidence: 'WYSOKA' }],
            files: [{ name: 'OPZ.pdf', role: 'OPZ', status: 'użyty', note: null, ocr: false }],
            warnings: ['uwaga'],
            coverage: { ...emptyCoverage, missingInputs: ['x.xlsx'] }
        },
        engine: { engineVersion: '1.1.0', promptVersion: 'abc', model: 'm' },
        usage: { costUsd: 0.0191, seconds: 3.5 }
    };

    it('mapuje komplet pól', () => {
        const analysis = analysisFromDoc(doc) as Analysis;
        expect(analysis.status).toBe('done');
        expect(analysis.finishedAt).toEqual(WHEN);
        expect(analysis.documentsMaybeIncomplete).toBe(true);
        expect(analysis.stale?.changedFiles).toEqual(['Zmiana SWZ.pdf']);
        expect(analysis.result?.items[0].sourceFile).toBe('OPZ.pdf');
        expect(analysis.result?.coverage.missingInputs).toEqual(['x.xlsx']);
        expect(analysis.documents?.excluded[0]).toEqual({ name: 'SWZ_stara.pdf', reason: 'deleted' });
        expect(analysis.usage?.costUsd).toBe(0.0191);
    });

    it('brak dokumentu lub nieznany stan: undefined', () => {
        expect(analysisFromDoc(undefined)).toBeUndefined();
        expect(analysisFromDoc({ status: 'cos' })).toBeUndefined();
    });

    it('analiza w toku nie ma wyniku, a nieznany werdykt jest odrzucany', () => {
        expect(analysisFromDoc({ status: 'analyzing' })?.result).toBeUndefined();
        expect(analysisFromDoc({ status: 'done', result: { verdict: 'MOŻE' } })?.result).toBeUndefined();
    });

    it('braki w polach nie psują mapowania', () => {
        const analysis = analysisFromDoc({ status: 'done', result: { verdict: 'SPRAWDŹ' }, documents: {} }) as Analysis;
        expect(analysis.result?.items).toEqual([]);
        expect(analysis.result?.coverage.unreadable).toEqual([]);
        expect(analysis.documents?.files).toEqual([]);
        expect(analysis.documentsMaybeIncomplete).toBe(false);
    });
});

describe('pozycje', () => {
    it('poniżej progu tylko przy znanej ilości i progu', () => {
        expect(isBelowThreshold(item({ quantity: 6 }))).toBe(true);
        expect(isBelowThreshold(item({ quantity: 10 }))).toBe(false);
        expect(isBelowThreshold(item({ quantity: null }))).toBe(false);
        expect(isBelowThreshold(item({ threshold: null }))).toBe(false);
    });

    it('oznaczenia pozycji', () => {
        expect(itemFlags(item())).toEqual([]);
        expect(itemFlags(item({ option: true, bundled: true, quantityConflict: true, quantity: 2 })))
            .toEqual(['opcja', 'w zestawie', 'rozbieżne ilości', 'poniżej progu']);
    });

    it('pewność po polsku', () => {
        expect(confidenceLabel('WYSOKA')).toBe('wysoka');
        expect(confidenceLabel('ŚREDNIA')).toBe('średnia');
        expect(confidenceLabel(null)).toBe('—');
        expect(confidenceLabel('NIEZNANA')).toBe('nieznana');
    });
});

describe('pokrycie i ostrzeżenia', () => {
    it('pełne pokrycie bez ostrzeżeń: pusta lista', () => {
        expect(coverageNotes(result())).toEqual([]);
    });

    it('opisuje braki po polsku, skraca długie listy i dopisuje ostrzeżenia', () => {
        const notes = coverageNotes(result({
            warnings: ['uwaga modelu'],
            coverage: {
                ...emptyCoverage, missingInputs: ['a.xlsx'], unreadable: ['b.rar'], partial: ['c.pdf'],
                archiveProblems: ['d.zip'], truncated: ['e.pdf'], keywordHits: ['słowo „drukarka" w pliku, którego model nie widział']
            }
        }));
        expect(notes).toEqual([
            'Nie pobrano z platformy: a.xlsx', 'Nie przeczytano: b.rar', 'Przeczytano niepełnie: c.pdf', 'Problem z paczką: d.zip',
            'Model nie widział całości (limit rozmiaru): e.pdf', 'słowo „drukarka" w pliku, którego model nie widział', 'uwaga modelu'
        ]);
        const many = coverageNotes(result({ coverage: { ...emptyCoverage, unreadable: ['1', '2', '3', '4', '5'] } }));
        expect(many).toEqual(['Nie przeczytano: 1; 2; 3 (+2 kolejnych)']);
        const hits = coverageNotes(result({ coverage: { ...emptyCoverage, keywordHits: ['a', 'b', 'c', 'd', 'e'] } }));
        expect(hits[hits.length - 1]).toBe('…i 2 kolejnych trafień słów kluczowych poza tym, co widział model.');
    });
});

describe('kopiowanie pozycji', () => {
    it('brak pozycji: null', () => {
        expect(itemsForReport([])).toBeNull();
    });

    it('wiersz na pozycję i lista HTML z ucieczką znaków', () => {
        const copy = itemsForReport([item({ name: 'Laptop <15">' }), item({ category: 'MONITOR', name: null, quantity: null, part: null, option: true })]);
        expect(copy?.text).toBe('LAPTOP: Laptop <15"> · 40 szt. · część 1\nMONITOR · brak ilości · (opcja)');
        expect(copy?.html).toBe('<ul><li>LAPTOP: Laptop &lt;15&quot;&gt; · 40 szt. · część 1</li><li>MONITOR · brak ilości · (opcja)</li></ul>');
    });

    it('znacznik „poniżej progu" nie trafia do raportu', () => {
        expect(itemsForReport([item({ quantity: 6 })])?.text).toBe('LAPTOP: Laptop 15,6" · 6 szt. · część 1');
    });
});

describe('pozostałe', () => {
    it('adres oryginału pliku po ścieżce', () => {
        const analysis = analysisFromDoc({ status: 'done', documents: { files: [{ path: 'OPZ.pdf', url: 'https://x/1', status: 'ok' }] } }) as Analysis;
        expect(fileUrl(analysis, 'OPZ.pdf')).toBe('https://x/1');
        expect(fileUrl(analysis, 'inny.pdf')).toBeNull();
    });

    it('klawisze 1-4 wybierają status, reszta nie', () => {
        expect(statusIndexFromKey('1')).toBe(0);
        expect(statusIndexFromKey('4')).toBe(3);
        expect(statusIndexFromKey('5')).toBeNull();
        expect(statusIndexFromKey('j')).toBeNull();
    });
});
