import { Tender } from '../types/Tender';
import { AnalysisSummary } from '../types/AnalysisSummary';
import { analysisAction, analysisBadge, ANONYMOUS_ANALYSIS_HINT } from './analysis';
import { tenderFromDoc } from './tenderMapping';

const NOW = new Date(2026, 10, 9, 10, 0);

const tenderWith = (summary?: AnalysisSummary): Tender => ({
    id: 'T1', title: 't', isIT: true, ...(summary && { analysisSummary: summary })
} as unknown as Tender);

const real = { enabled: true, isRealAccount: true, canAnalyze: true };

describe('analysisBadge', () => {
    it('brak analizy: brak plakietki', () => {
        expect(analysisBadge(tenderWith(), NOW)).toBeNull();
    });

    it('trwająca analiza', () => {
        for (const status of ['queued', 'resolving', 'analyzing'] as const) {
            expect(analysisBadge(tenderWith({ status }), NOW)?.text).toBe('⏳ analiza…');
        }
    });

    it('czekanie pokazuje godzinę następnego sprawdzenia', () => {
        const badge = analysisBadge(tenderWith({ status: 'waiting_documents', nextCheckAt: new Date(2026, 10, 9, 11, 40) }), NOW);
        expect(badge?.text).toBe('⏳ czekam na komplet (do 11:40)');
    });

    it('werdykty mają osobne tony, ODPUŚCIĆ nie jest ostrzeżeniem', () => {
        const tone = (verdict: 'WPISAĆ' | 'SPRAWDŹ' | 'ODPUŚCIĆ') => analysisBadge(tenderWith({ status: 'done', verdict }), NOW)?.tone;
        expect(tone('WPISAĆ')).toBe('enter');
        expect(tone('SPRAWDŹ')).toBe('check');
        expect(tone('ODPUŚCIĆ')).toBe('skip');
        expect(analysisBadge(tenderWith({ status: 'done', verdict: 'ODPUŚCIĆ' }), NOW)?.text).toBe('◆ ODPUŚCIĆ');
    });

    it('dopiski o nowych plikach i niepełnej dokumentacji', () => {
        const badge = analysisBadge(tenderWith({ status: 'done', verdict: 'WPISAĆ', stale: true, maybeIncomplete: true }), NOW);
        expect(badge?.text).toBe('◆ WPISAĆ · ⚠ nowe pliki · ⚠ dokumentacja mogła być niepełna');
        expect(badge?.title).toContain('zmieniła się po analizie');
    });

    it('ODPUŚCIĆ w podpowiedzi jest podpowiedzią, nie zakazem', () => {
        expect(analysisBadge(tenderWith({ status: 'done', verdict: 'ODPUŚCIĆ' }), NOW)?.title).toContain('nie zakaz');
    });

    it('stan done bez werdyktu nie daje plakietki', () => {
        expect(analysisBadge(tenderWith({ status: 'done' }), NOW)).toBeNull();
    });

    it('błędy: nieudana analiza i ręczne sprawdzenie z powodem w podpowiedzi', () => {
        expect(analysisBadge(tenderWith({ status: 'failed', errorCode: 'MODEL_UNAVAILABLE' }), NOW)).toMatchObject({ text: '⚠ analiza nieudana', tone: 'warn' });
        const manual = analysisBadge(tenderWith({ status: 'needs_manual', errorCode: 'UNSUPPORTED_PLATFORM' }), NOW);
        expect(manual?.text).toBe('📄 wymaga ręcznego sprawdzenia');
        expect(manual?.title).toContain('nie pobieramy');
        expect(analysisBadge(tenderWith({ status: 'failed', errorCode: 'COS_NOWEGO' }), NOW)?.title).toBe('Wystąpił błąd analizy.');
    });
});

describe('analysisAction', () => {
    it('analiza wyłączona: brak przycisku, ale wynik można otworzyć', () => {
        expect(analysisAction(tenderWith(), { ...real, enabled: false })).toBeNull();
        expect(analysisAction(tenderWith({ status: 'done', verdict: 'WPISAĆ' }), { ...real, enabled: false })?.kind).toBe('open');
    });

    it('kolejne stany przycisku', () => {
        expect(analysisAction(tenderWith(), real)).toMatchObject({ kind: 'analyze', label: 'Analizuj', disabled: false });
        expect(analysisAction(tenderWith({ status: 'analyzing' }), real)).toMatchObject({ kind: 'running', label: 'Analizuję…', disabled: true });
        expect(analysisAction(tenderWith({ status: 'waiting_documents' }), real)).toMatchObject({ kind: 'waiting', label: 'Czekam na dokumenty', disabled: false });
        expect(analysisAction(tenderWith({ status: 'done', verdict: 'SPRAWDŹ' }), real)).toMatchObject({ kind: 'open', label: 'Ocena' });
        expect(analysisAction(tenderWith({ status: 'failed' }), real)).toMatchObject({ kind: 'reanalyze' });
        expect(analysisAction(tenderWith({ status: 'needs_manual' }), real)).toMatchObject({ kind: 'reanalyze' });
    });

    it('sesja anonimowa: przycisk wyszarzony z podpowiedzią', () => {
        const action = analysisAction(tenderWith(), { ...real, isRealAccount: false });
        expect(action).toMatchObject({ kind: 'analyze', disabled: true, title: ANONYMOUS_ANALYSIS_HINT });
    });

    it('kopia spoza bazy wspólnej nie ma przycisku uruchamiania, ale ma otwarcie wyniku', () => {
        expect(analysisAction(tenderWith(), { ...real, canAnalyze: false })).toBeNull();
        expect(analysisAction(tenderWith({ status: 'done', verdict: 'WPISAĆ' }), { ...real, canAnalyze: false })?.kind).toBe('open');
    });
});

describe('mapowanie analysisSummary z dokumentu', () => {
    const base = { publicationNumber: '1', title: 't', buyerName: 'b', buyerCity: 'c', publicationDate: '2026-11-09', deadlineDate: null, link: 'l', source: 'TED', country: 'POL' };
    const ts = (date: Date) => ({ toDate: () => date });

    it('odczytuje stan, werdykt, terminy i flagi', () => {
        const nextCheckAt = new Date(2026, 10, 9, 11, 40);
        const tender = tenderFromDoc({
            ...base,
            analysisSummary: { status: 'done', verdict: 'WPISAĆ', errorCode: null, finishedAt: ts(NOW), nextCheckAt: ts(nextCheckAt), maybeIncomplete: true, stale: true }
        }, 'T1');
        expect(tender.analysisSummary).toEqual({
            status: 'done', verdict: 'WPISAĆ', errorCode: undefined, finishedAt: NOW, nextCheckAt, maybeIncomplete: true, stale: true
        });
    });

    it('nieznany stan lub brak pola: przetarg wygląda na nieanalizowany', () => {
        expect(tenderFromDoc({ ...base, analysisSummary: { status: 'cos' } }, 'T1').analysisSummary).toBeUndefined();
        expect(tenderFromDoc(base, 'T1').analysisSummary).toBeUndefined();
    });

    it('nieznany werdykt jest odrzucany', () => {
        expect(tenderFromDoc({ ...base, analysisSummary: { status: 'done', verdict: 'MOŻE' } }, 'T1').analysisSummary?.verdict).toBeUndefined();
    });
});
