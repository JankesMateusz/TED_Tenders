import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import UserPanel from './UserPanel';

let mockRole = 'admin';
jest.mock('../context/AuthContext', () => ({ useAuth: () => ({ role: mockRole }) }));
jest.mock('./CpvDictionary', () => () => <input aria-label="słownik" />);
jest.mock('./UsersPanel', () => () => <p>lista użytkowników</p>);
jest.mock('./AdminPanel', () => () => <p>narzędzia</p>);

beforeEach(() => {
    mockRole = 'admin';
});

describe('UserPanel', () => {
    it('administrator przełącza zakładki, a wpisany tekst nie ginie', () => {
        render(<UserPanel online={[]} onClose={jest.fn()} />);
        expect(screen.queryByText('lista użytkowników')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('słownik'), { target: { value: 'serwery' } });
        fireEvent.click(screen.getByRole('tab', { name: 'Użytkownicy (0 online)' }));
        expect(screen.getByText('lista użytkowników')).toBeVisible();
        fireEvent.click(screen.getByRole('tab', { name: 'Słownik CPV' }));
        expect(screen.getByLabelText('słownik')).toHaveValue('serwery');
    });

    it('narzędzia są w osobnej zakładce', () => {
        render(<UserPanel online={[]} onClose={jest.fn()} />);
        fireEvent.click(screen.getByRole('tab', { name: 'Administracja' }));
        expect(screen.getByText('narzędzia')).toBeVisible();
    });

    it('strzałki zmieniają zakładkę', () => {
        render(<UserPanel online={[]} onClose={jest.fn()} />);
        fireEvent.keyDown(screen.getByRole('tab', { name: 'Słownik CPV' }), { key: 'ArrowRight' });
        expect(screen.getByRole('tab', { name: /Użytkownicy/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('członek zespołu nie ma zakładki użytkowników', () => {
        mockRole = 'member';
        render(<UserPanel online={[]} onClose={jest.fn()} />);
        expect(screen.getAllByRole('tab')).toHaveLength(1);
    });
});
