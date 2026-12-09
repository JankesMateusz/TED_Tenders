import React, { useEffect } from 'react';
import CpvDictionary from './CpvDictionary';
import styles from './UserPanel.module.css';

/** Panel użytkownika: na razie jedna sekcja (Słownik CPV); kolejne sekcje dopinamy poniżej. */
const UserPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    return (
        <div className={styles.overlay} onClick={onClose}>
            <div className={styles.panel} role="dialog" aria-modal="true" aria-label="Panel użytkownika" onClick={(event) => event.stopPropagation()}>
                <div className={styles.header}>
                    <h2 className={styles.title}>Panel użytkownika</h2>
                    <button type="button" className={styles.close} onClick={onClose}>Zamknij</button>
                </div>
                <CpvDictionary />
            </div>
        </div>
    );
};

export default UserPanel;
