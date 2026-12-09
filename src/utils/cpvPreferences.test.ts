import { getCpvNodeChoice, MAX_CPV_NODES, setCpvNodeChoice } from './cpvPreferences';

const empty = { added: [], removed: [] };

describe('setCpvNodeChoice', () => {
    it('dodaje i odejmuje węzeł', () => {
        expect(setCpvNodeChoice(empty, '45', 'include')).toEqual({ added: ['45'], removed: [] });
        expect(setCpvNodeChoice(empty, '3021', 'exclude')).toEqual({ added: [], removed: ['3021'] });
    });

    it('zmiana wyboru przenosi węzeł między listami', () => {
        const included = setCpvNodeChoice(empty, '45', 'include');
        expect(setCpvNodeChoice(included, '45', 'exclude')).toEqual({ added: [], removed: ['45'] });
    });

    it('inherit kasuje własny wpis', () => {
        const prefs = { added: ['45'], removed: ['3021'] };
        expect(setCpvNodeChoice(prefs, '45', 'inherit')).toEqual({ added: [], removed: ['3021'] });
    });

    it('wybór dla gałęzi kasuje wyjątki podrzędne, ale nie sąsiednie', () => {
        const prefs = { added: ['4523', '46'], removed: ['4511'] };
        expect(setCpvNodeChoice(prefs, '45', 'include')).toEqual({ added: ['46', '45'], removed: [] });
    });

    it('zwraca te same preferencje, gdy nic się nie zmienia', () => {
        const prefs = { added: ['45'], removed: [] };
        expect(setCpvNodeChoice(prefs, '45', 'include')).toBe(prefs);
        expect(setCpvNodeChoice(empty, '45', 'inherit')).toBe(empty);
    });

    it('nie przekracza limitu wpisów', () => {
        const full = { added: Array.from({ length: MAX_CPV_NODES }, (_, index) => String(10000 + index)), removed: [] };
        expect(setCpvNodeChoice(full, '99', 'include')).toBe(full);
    });
});

describe('getCpvNodeChoice', () => {
    it('odczytuje wybór użytkownika', () => {
        const prefs = { added: ['45'], removed: ['3021'] };
        expect(getCpvNodeChoice(prefs, '45')).toBe('include');
        expect(getCpvNodeChoice(prefs, '3021')).toBe('exclude');
        expect(getCpvNodeChoice(prefs, '30')).toBe('inherit');
    });
});
