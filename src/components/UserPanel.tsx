import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import type { OnlineEntry } from '../hooks/usePresence';
import AdminPanel from './AdminPanel';
import UsersPanel from './UsersPanel';
import CpvDictionary from './CpvDictionary';
import styles from './UserPanel.module.css';

type TabKey = 'cpv' | 'users' | 'admin';

/** Panel użytkownika: Słownik CPV dla każdego, a dla administratora także „Użytkownicy” i „Administracja”. */
const UserPanel: React.FC<{ online: OnlineEntry[]; onClose: () => void }> = ({ online, onClose }) => {
    const { role } = useAuth();
    const isAdmin = role === 'admin';
    const [activeTab, setActiveTab] = useState<TabKey>('cpv');
    // Zakładkę montujemy przy pierwszym otwarciu i zostawiamy, żeby przełączanie nie gubiło wpisanych danych
    const [visited, setVisited] = useState<TabKey[]>(['cpv']);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    const tabs: { key: TabKey; label: string }[] = [
        { key: 'cpv', label: 'Słownik CPV' },
        ...(isAdmin
            ? [
                { key: 'users' as const, label: `Użytkownicy (${online.length} online)` },
                { key: 'admin' as const, label: 'Administracja' }
            ]
            : [])
    ];

    const select = (key: TabKey) => {
        setActiveTab(key);
        setVisited((previous) => (previous.includes(key) ? previous : [...previous, key]));
    };

    const handleTabKeyDown = (event: React.KeyboardEvent, index: number) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const next = tabs[(index + step + tabs.length) % tabs.length].key;
        select(next);
        document.getElementById(`user-panel-tab-${next}`)?.focus();
    };

    return (
        <div className={styles.overlay} onClick={onClose}>
            <div className={styles.panel} role="dialog" aria-modal="true" aria-label="Panel użytkownika" onClick={(event) => event.stopPropagation()}>
                <div className={styles.header}>
                    <h2 className={styles.title}>Panel użytkownika</h2>
                    <button type="button" className={styles.close} onClick={onClose}>Zamknij</button>
                </div>
                <div className={styles.tabs} role="tablist" aria-label="Sekcje panelu">
                    {tabs.map(({ key, label }, index) => (
                        <button
                            key={key}
                            id={`user-panel-tab-${key}`}
                            type="button"
                            role="tab"
                            className={styles.tab}
                            aria-selected={activeTab === key}
                            aria-controls={`user-panel-${key}`}
                            tabIndex={activeTab === key ? 0 : -1}
                            onClick={() => select(key)}
                            onKeyDown={(event) => handleTabKeyDown(event, index)}
                        >
                            {label}
                        </button>
                    ))}
                </div>
                {tabs.map(({ key }) => (
                    <div key={key} id={`user-panel-${key}`} role="tabpanel" aria-labelledby={`user-panel-tab-${key}`} hidden={activeTab !== key}>
                        {visited.includes(key) && (
                            <>
                                {key === 'cpv' && <CpvDictionary />}
                                {key === 'users' && <UsersPanel online={online} />}
                                {key === 'admin' && <AdminPanel />}
                            </>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
};

export default UserPanel;
