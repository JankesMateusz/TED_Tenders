import { IT_CPV_CODES } from './cpvCodes';
import { createCpvMatcher, toCpvNode } from './cpvMatcher';
import { isItRelatedCpv } from './cpvFilter';

describe('toCpvNode', () => {
    it('obcina cyfrę kontrolną i końcowe zera', () => {
        expect(toCpvNode('30213000-5')).toBe('30213');
        expect(toCpvNode('45000000')).toBe('45');
        expect(toCpvNode('30200000')).toBe('302');
        expect(toCpvNode('3021')).toBe('3021');
    });

    it('odrzuca błędne wejście', () => {
        expect(toCpvNode('')).toBeNull();
        expect(toCpvNode('abc')).toBeNull();
        expect(toCpvNode('1')).toBeNull();
    });
});

describe('createCpvMatcher', () => {
    it('bez preferencji działa jak isItRelatedCpv', () => {
        const matcher = createCpvMatcher({ added: [], removed: [] });
        for (const code of [...Object.keys(IT_CPV_CODES), '45000000-7', '', '3021', '30213000-5']) {
            expect(matcher(code)).toBe(isItRelatedCpv(code));
        }
    });

    it('dodany dział obejmuje całą gałąź, także z cyfrą kontrolną', () => {
        const matcher = createCpvMatcher({ added: ['45'], removed: [] });
        expect(matcher('45000000-7')).toBe(true);
        expect(matcher('45233120')).toBe(true);
        expect(matcher('44000000')).toBe(false);
        expect(matcher('30213000')).toBe(true);
    });

    it('odjęty prefiks wyłącza kody domyślne w tej gałęzi', () => {
        const matcher = createCpvMatcher({ added: [], removed: ['3021'] });
        expect(matcher('30213000')).toBe(false);
        expect(matcher('30231000')).toBe(true);
    });

    it('najdłuższy prefiks wygrywa: dział dodany, klasa odjęta', () => {
        const matcher = createCpvMatcher({ added: ['45'], removed: ['4523'] });
        expect(matcher('45233120')).toBe(false);
        expect(matcher('45111000')).toBe(true);
    });

    it('najdłuższy prefiks wygrywa: dział odjęty, kod z niego dodany', () => {
        const matcher = createCpvMatcher({ added: ['30213'], removed: ['30'] });
        expect(matcher('30213000')).toBe(true);
        expect(matcher('30213100')).toBe(true);
        expect(matcher('30231000')).toBe(false);
    });

    it('ten sam węzeł w obu listach: wygrywa „odjęte”', () => {
        const matcher = createCpvMatcher({ added: ['45'], removed: ['45'] });
        expect(matcher('45000000')).toBe(false);
    });

    it('błędne i puste kody nie pasują, gdy są wpisy użytkownika', () => {
        const matcher = createCpvMatcher({ added: ['45'], removed: [] });
        expect(matcher('')).toBe(false);
        expect(matcher('4500')).toBe(false);
    });
});
