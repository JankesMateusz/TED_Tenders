import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import AnalysisFeedback, { ItemRatingButtons } from './AnalysisFeedback';
import { useAnalysisFeedback } from '../hooks/useAnalysisFeedback';
import { Analysis } from '../types/Analysis';
import { StoredFeedback } from '../types/AnalysisFeedback';
import { getAnalysisFeedback, saveAnalysisFeedback } from '../utils/tendersApi';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../utils/tendersApi', () => ({ getAnalysisFeedback: jest.fn(), saveAnalysisFeedback: jest.fn() }));
const getMock = getAnalysisFeedback as jest.Mock;
const saveMock = saveAnalysisFeedback as jest.Mock;

const coverage = { unreadable: [], partial: [], skippedByName: [], archiveProblems: [], truncated: [], keywordHits: [], missingInputs: [] };
const item = (category: string, quantity: number) => ({ category, name: null, quantity, part: null, threshold: null, bundled: false, option: false, quantityConflict: false, sourceFile: null, quote: null, location: null, confidence: null });
const analysis: Analysis = {
    status: 'done', runId: 'run2', documentsMaybeIncomplete: false,
    result: { verdict: 'ODPUŚCIĆ', reasons: [], procedureType: null, acquisitionForm: null, items: [item('SERWER', 1), item('NAS', 2)], files: [], warnings: [], coverage }
};
const stored = (extra: Partial<StoredFeedback> = {}): StoredFeedback => ({
    docId: 'T1', verdictRating: 'too_strict', itemRatings: [{ index: 1, rating: 'wrong_qty' }], missing: [{ category: 'UPS', quantity: 3, description: 'zał. 2' }],
    note: 'brakuje UPS', updatedAt: '2026-11-09T10:00:00.000Z', runId: 'run2', verdict: 'ODPUŚCIĆ', revision: 1, ...extra
});

/** Tak jak w oknie oceny: jeden stan (hook), panel w lewej kolumnie i przyciski ocen w wierszach tabeli. */
const Harness: React.FC<{ enabled: boolean }> = ({ enabled }) => {
    const controller = useAnalysisFeedback('T1', analysis, enabled);
    return (
        <>
            <AnalysisFeedback controller={controller} categories={['SERWER', 'NAS']} />
            {(analysis.result?.items ?? []).map((entry, index) => (
                <ItemRatingButtons key={index} controller={controller} index={index} itemLabel={entry.category} />
            ))}
        </>
    );
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    getMock.mockReset().mockResolvedValue(null);
    saveMock.mockReset().mockResolvedValue(1);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

const render = async (enabled = true) => {
    await act(async () => { root.render(<Harness enabled={enabled} />); });
};
const button = (name: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === name) as HTMLButtonElement;
const itemButtons = (label: string) => Array.from(container.querySelectorAll(`[aria-label="Ocena pozycji: ${label}"] button`)) as HTMLButtonElement[];
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
};

describe('ocena wyniku analizy (panel i oceny pozycji)', () => {
    it('bez konta z uprawnieniami nie pyta o ocenę i nie woła API', async () => {
        await render(false);
        expect(container.textContent).toContain('Zaloguj się');
        expect(getMock).not.toHaveBeenCalled();
    });

    it('pusty formularz nie jest wysyłany', async () => {
        await render();
        await click(button('Zapisz ocenę'));
        expect(saveMock).not.toHaveBeenCalled();
        expect(container.textContent).toContain('Zaznacz coś albo napisz notatkę');
    });

    it('wysyła werdykt, ocenę pozycji z tabeli, brakujące pozycje i notatkę z jednego stanu', async () => {
        await render();
        await click(button('Za łagodny'));
        await click(itemButtons('NAS')[2]); // NAS: Zła ilość
        await click(button('+ Brakująca pozycja'));
        await type(container.querySelector('[aria-label="Kategoria brakującej pozycji"]') as HTMLInputElement, ' UPS ');
        await type(container.querySelector('[aria-label="Ilość brakującej pozycji"]') as HTMLInputElement, '3');
        await type(container.querySelector('textarea') as HTMLTextAreaElement, ' brakuje UPS ');
        await click(button('Zapisz ocenę'));
        expect(saveMock).toHaveBeenCalledWith('T1', {
            verdictRating: 'too_lenient', itemRatings: [{ index: 1, rating: 'wrong_qty' }],
            missing: [{ category: 'UPS', quantity: 3, description: '' }], note: 'brakuje UPS'
        });
        expect(container.textContent).toContain('Zapisano ocenę');
    });

    it('ponowne kliknięcie zaznaczonej opcji cofa wybór (werdykt i pozycja)', async () => {
        await render();
        await click(button('Trafny'));
        expect(button('Trafny').getAttribute('aria-pressed')).toBe('true');
        await click(button('Trafny'));
        expect(button('Trafny').getAttribute('aria-pressed')).toBe('false');
        await click(itemButtons('SERWER')[0]);
        expect(itemButtons('SERWER')[0].getAttribute('aria-pressed')).toBe('true');
        await click(itemButtons('SERWER')[0]);
        expect(itemButtons('SERWER')[0].getAttribute('aria-pressed')).toBe('false');
    });

    it('wypełnia panel i przyciski w tabeli zapisaną oceną tego samego przebiegu', async () => {
        getMock.mockResolvedValue(stored());
        await render();
        expect(button('Za ostry').getAttribute('aria-pressed')).toBe('true');
        expect(itemButtons('NAS')[2].getAttribute('aria-pressed')).toBe('true');
        expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('brakuje UPS');
        expect((container.querySelector('[aria-label="Ilość brakującej pozycji"]') as HTMLInputElement).value).toBe('3');
        expect(container.textContent).toContain('Zapisana ocena');
        expect(button('Zapisz zmiany')).toBeTruthy();
    });

    it('ocena z wcześniejszego przebiegu: ostrzeżenie i bez przenoszenia ocen pozycji', async () => {
        getMock.mockResolvedValue(stored({ runId: 'run1' }));
        await render();
        expect(container.textContent).toContain('dotyczyła wcześniejszego wyniku');
        expect(container.querySelectorAll('[aria-pressed="true"]').length).toBe(1); // tylko werdykt, żadna pozycja
        expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('brakuje UPS');
    });

    it('brakująca pozycja bez kategorii jest odrzucana przed wysłaniem', async () => {
        await render();
        await click(button('+ Brakująca pozycja'));
        await type(container.querySelector('[aria-label="Opis brakującej pozycji"]') as HTMLInputElement, 'coś');
        await click(button('Zapisz ocenę'));
        expect(saveMock).not.toHaveBeenCalled();
        expect(container.textContent).toContain('podaj kategorię');
    });

    it('błąd z serwera jest pokazany, a ogólny awaryjny komunikat nie zdradza szczegółów', async () => {
        await render();
        await click(button('Trafny'));
        saveMock.mockRejectedValueOnce(Object.assign(new Error('Ten przetarg nie ma zakończonej analizy do oceny.'), { code: 'functions/failed-precondition' }));
        await click(button('Zapisz ocenę'));
        expect(container.textContent).toContain('nie ma zakończonej analizy');
        saveMock.mockRejectedValueOnce(Object.assign(new Error('INTERNAL stack trace'), { code: 'functions/internal' }));
        await click(button('Zapisz ocenę'));
        expect(container.textContent).toContain('Nie udało się zapisać oceny');
        expect(container.textContent).not.toContain('stack trace');
    });

    it('błąd wczytania wcześniejszej oceny nie blokuje formularza', async () => {
        getMock.mockRejectedValue(new Error('x'));
        await render();
        expect(container.textContent).toContain('Nie udało się wczytać Twojej wcześniejszej oceny');
        expect(button('Trafny')).toBeTruthy();
    });
});
