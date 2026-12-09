import dictionary from '../data/cpvDictionary.json';
import { IT_CPV_CODES } from './cpvCodes';
import { createCpvMatcher } from './cpvMatcher';
import { buildCpvTree, getAncestorNames, getBranchCoverage, searchCpv } from './cpvTree';

const small = {
    '30000000': 'Maszyny biurowe',
    '30200000': 'Urządzenia komputerowe',
    '30210000': 'Maszyny do przetwarzania danych',
    '30213000': 'Komputery osobiste',
    '30213100': 'Komputery przenośne',
    '45000000': 'Roboty budowlane'
};
const tree = buildCpvTree(small);

describe('buildCpvTree', () => {
    it('wyprowadza hierarchię z kodów', () => {
        expect(tree.roots).toEqual(['30', '45']);
        expect(tree.nodes.get('30')!.children).toEqual(['302']);
        expect(tree.nodes.get('3021')!.parent).toBe('302');
        expect(tree.nodes.get('30213')!.children).toEqual(['302131']);
    });

    it('pełny słownik: każdy kod ma węzeł, a kody IT są w drzewie', () => {
        const full = buildCpvTree(dictionary);
        expect(full.nodes.size).toBe(Object.keys(dictionary).length);
        const byCode = new Set(Array.from(full.nodes.values()).map((n) => n.code));
        for (const code of Object.keys(IT_CPV_CODES)) expect(byCode.has(code)).toBe(true);
        expect(full.roots.length).toBeGreaterThan(30);
    });
});

describe('getBranchCoverage', () => {
    it('rozróżnia całość, część i brak', () => {
        expect(getBranchCoverage(tree, '45', createCpvMatcher({ added: ['45'], removed: [] }))).toBe('all');
        expect(getBranchCoverage(tree, '45', createCpvMatcher({ added: [], removed: [] }))).toBe('none');
        expect(getBranchCoverage(tree, '30213', createCpvMatcher({ added: ['30213'], removed: ['302131'] }))).toBe('some');
    });
});

describe('searchCpv', () => {
    it('szuka po kodzie i po słowach bez diakrytyków', () => {
        expect(searchCpv(tree, '30213').nodes.map((n) => n.code)).toEqual(['30213000', '30213100']);
        expect(searchCpv(tree, 'komputery przenosne').nodes.map((n) => n.code)).toEqual(['30213100']);
        expect(searchCpv(tree, 'ROBOTY').nodes.map((n) => n.code)).toEqual(['45000000']);
    });

    it('obcina wyniki do limitu', () => {
        const result = searchCpv(tree, '30', 2);
        expect(result.nodes).toHaveLength(2);
        expect(result.truncated).toBe(true);
    });

    it('puste zapytanie nic nie zwraca', () => {
        expect(searchCpv(tree, '  ').nodes).toEqual([]);
    });
});

describe('getAncestorNames', () => {
    it('zwraca ścieżkę od działu', () => {
        expect(getAncestorNames(tree, '302131')).toEqual(['Maszyny biurowe', 'Urządzenia komputerowe', 'Maszyny do przetwarzania danych', 'Komputery osobiste']);
    });
});
