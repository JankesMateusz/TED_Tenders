import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import AssessmentDialog from './AssessmentDialog';
import { Analysis } from '../types/Analysis';
import { Tender } from '../types/Tender';
import { getAnalysisFeedback } from '../utils/tendersApi';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockToggleStatus = jest.fn();
let mockState: { loading: boolean; analysis: Analysis | undefined; error: boolean };

jest.mock('../hooks/useAnalysis', () => ({ useAnalysis: () => mockState }));
jest.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { uid: 'u', isAnonymous: false }, role: 'admin' }) }));
jest.mock('../context/UserPreferencesContext', () => ({ useUserPreferences: () => ({ toggleStatus: mockToggleStatus }) }));
jest.mock('../utils/tendersApi', () => ({ analyzeTender: jest.fn(), getAnalysisFeedback: jest.fn(), saveAnalysisFeedback: jest.fn() }));

const tender = { id: 'T1', title: 'Dostawa laptopów', buyerName: 'Urząd', buyerCity: 'Kraków', publicationNumber: '2026/BZP 1' } as Tender;

const coverage = { unreadable: [], partial: [], skippedByName: [], archiveProblems: [], truncated: [], keywordHits: [], missingInputs: [] };
const done: Analysis = {
    status: 'done', documentsMaybeIncomplete: true, requestedByEmail: 'anna@example.com', finishedAt: new Date(2026, 10, 9, 10, 42),
    stale: { changedFiles: ['Zmiana SWZ.pdf'] },
    documents: {
        platform: 'ezamowienia', sourceUrl: 'https://ezamowienia.gov.pl/x',
        files: [{ path: 'OPZ.pdf', url: 'https://ezamowienia.gov.pl/f/1', status: 'ok' }], excluded: [{ name: 'SWZ_stara.pdf', reason: 'deleted' }]
    },
    result: {
        verdict: 'WPISAĆ', reasons: ['LAPTOP: 40 szt. (próg 10)'], procedureType: 'PRZETARG', acquisitionForm: 'ZAKUP',
        items: [{ category: 'LAPTOP', name: 'Laptop', quantity: 40, part: '1', threshold: 10, bundled: false, option: true, quantityConflict: false, sourceFile: 'OPZ.pdf', quote: 'dostawa 40 szt.', location: null, confidence: 'WYSOKA' }],
        files: [{ name: 'OPZ.pdf', role: 'OPZ', status: 'użyty', note: null, ocr: true }],
        warnings: [], coverage: { ...coverage, unreadable: ['zalacznik.rar'] }
    },
    engine: { engineVersion: '1.1.0', promptVersion: 'abc', model: 'm' }, usage: { costUsd: 0.0191, seconds: 3.5 }
};

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
    // jsdom nie implementuje <dialog>
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
});

beforeEach(() => {
    mockToggleStatus.mockClear();
    (getAnalysisFeedback as jest.Mock).mockReturnValue(new Promise(() => undefined)); // CRA resetuje mocki przed każdym testem; ocena nie jest tu przedmiotem testu
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

const render = (state: typeof mockState, onClose = jest.fn()) => {
    mockState = state;
    act(() => root.render(<AssessmentDialog tender={tender} canAct onClose={onClose} />));
    return onClose;
};

describe('AssessmentDialog', () => {
    it('wynik: werdykt, pozycje z cytatem i linkiem do oryginału, pliki, ostrzeżenia, paski i stopka admina', () => {
        render({ loading: false, analysis: done, error: false });
        const text = container.textContent ?? '';
        expect(text).toContain('◆ WPISAĆ');
        expect(text).toContain('LAPTOP: 40 szt. (próg 10)');
        expect(text).toContain('dostawa 40 szt.');
        expect(text).toContain('opcja');
        expect(text).toContain('Wykluczone przez platformę: „SWZ_stara.pdf" (usunięty przez zamawiającego)');
        expect(text).toContain('Nie przeczytano: zalacznik.rar');
        expect(text).toContain('Dokumentacja zmieniła się po ocenie: „Zmiana SWZ.pdf"');
        expect(text).toContain('mogła być niepełna');
        expect(text).toContain('silnik 1.1.0');
        expect(text).toContain('0.019 USD');
        expect(container.querySelector('a[href="https://ezamowienia.gov.pl/f/1"]')).not.toBeNull();
        expect(container.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    });

    it('trwająca analiza i czekanie na dokumenty', () => {
        render({ loading: false, analysis: { status: 'analyzing', documentsMaybeIncomplete: false }, error: false });
        expect(container.textContent).toContain('Analiza trwa');
        render({ loading: false, analysis: { status: 'waiting_documents', documentsMaybeIncomplete: false, waiting: { reason: 'QUIET_PERIOD', nextCheckAt: new Date(2026, 10, 9, 11, 40) } }, error: false });
        expect(container.textContent).toContain('Czekam, aż zamawiający opublikuje komplet dokumentów');
        expect(container.textContent).toContain('11:40');
    });

    it('porażka pokazuje komunikat i link do strony postępowania; brak oceny i błąd odczytu mają osobne komunikaty', () => {
        render({
            loading: false, error: false,
            analysis: { status: 'needs_manual', documentsMaybeIncomplete: false, error: { code: 'UNSUPPORTED_PLATFORM', message: 'Platforma nieobsługiwana.' }, documents: { platform: null, sourceUrl: 'https://x.pl/p', files: [], excluded: [] } }
        });
        expect(container.textContent).toContain('Platforma nieobsługiwana.');
        expect(container.querySelector('a[href="https://x.pl/p"]')).not.toBeNull();
        render({ loading: false, analysis: undefined, error: false });
        expect(container.textContent).toContain('nie ma oceny');
        render({ loading: false, analysis: undefined, error: true });
        expect(container.textContent).toContain('Nie udało się wczytać oceny');
        render({ loading: true, analysis: undefined, error: false });
        expect(container.textContent).toContain('Wczytuję ocenę');
    });

    it('klawisze 1-4 ustawiają status i nie wypływają do skrótów listy, inne klawisze też nie', () => {
        render({ loading: false, analysis: done, error: false });
        const outside = jest.fn();
        window.addEventListener('keydown', outside);
        const dialog = container.querySelector('dialog') as HTMLDialogElement;
        act(() => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true })); });
        expect(mockToggleStatus).toHaveBeenCalledWith(tender, 'entered');
        act(() => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
        expect(mockToggleStatus).toHaveBeenCalledTimes(1);
        expect(outside).not.toHaveBeenCalled();
        window.removeEventListener('keydown', outside);
    });

    it('przycisk statusu i zamknięcie', () => {
        const onClose = render({ loading: false, analysis: done, error: false });
        const buttons = Array.from(container.querySelectorAll('button'));
        act(() => { buttons.find((button) => button.textContent?.includes('Do wyjaśnienia'))?.click(); });
        expect(mockToggleStatus).toHaveBeenCalledWith(tender, 'toClarify');
        act(() => { buttons.find((button) => button.textContent === 'Zamknij')?.click(); });
        expect(onClose).toHaveBeenCalled();
    });
});
