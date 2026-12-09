import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import CpvDictionary from './CpvDictionary';
import type { CpvPreferences } from '../utils/cpvMatcher';

jest.mock('../firebase', () => ({ db: {}, auth: {}, functions: {} }));

let mockPreferences: CpvPreferences = { added: [], removed: [] };
const mockSetNodeChoice = jest.fn((node: string, choice: 'include' | 'exclude' | 'inherit') => {
    mockPreferences = jest.requireActual('../utils/cpvPreferences').setCpvNodeChoice(mockPreferences, node, choice);
});

let mockCanEdit = true;

jest.mock('../context/CpvPreferencesContext', () => ({
    useCpvPreferences: () => ({
        preferences: mockPreferences,
        matchesCpv: jest.requireActual('../utils/cpvMatcher').createCpvMatcher(mockPreferences),
        isCustomized: mockPreferences.added.length + mockPreferences.removed.length > 0,
        canEdit: mockCanEdit,
        lastChange: null,
        setNodeChoice: mockSetNodeChoice,
        resetToDefault: jest.fn(),
        error: null
    })
}));

beforeEach(() => {
    mockPreferences = { added: [], removed: [] };
    mockSetNodeChoice.mockClear();
    mockCanEdit = true;
});

describe('CpvDictionary', () => {
    it('bez uprawnień administratora lista jest tylko do odczytu', async () => {
        mockCanEdit = false;
        render(<CpvDictionary />);
        expect(await screen.findByLabelText(/^45000000/)).toBeDisabled();
        expect(screen.getByText(/Listę edytuje administrator/)).toBeInTheDocument();
    });

    it('wczytuje słownik i pokazuje działy', async () => {
        render(<CpvDictionary />);
        expect(await screen.findByLabelText(/^45000000 Roboty budowlane/)).toBeInTheDocument();
    });

    it('wyszukuje po kodzie i zaznaczenie dodaje węzeł', async () => {
        render(<CpvDictionary />);
        await screen.findByLabelText(/^45000000/);
        fireEvent.change(screen.getByLabelText('Szukaj w słowniku CPV'), { target: { value: '45000000' } });
        fireEvent.click(await screen.findByLabelText(/^45000000 Roboty budowlane/));
        expect(mockSetNodeChoice).toHaveBeenCalledWith('45', 'include');
    });

    it('rozwija gałąź po kliknięciu strzałki', async () => {
        render(<CpvDictionary />);
        await screen.findByLabelText(/^45000000/);
        fireEvent.click(screen.getByRole('button', { name: /^Rozwiń: Roboty budowlane/ }));
        expect(await screen.findByLabelText(/^45100000/)).toBeInTheDocument();
    });
});
