import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useOnlineUsers, useReportPresence } from '../hooks/usePresence';
import CommentBell from './CommentBell';
import UserPanel from './UserPanel';
import LoginScreen from './LoginScreen';
import styles from './Header.module.css';

/** Konto użytkownika w pasku aplikacji: e-mail, panel użytkownika, logowanie i wylogowanie. */
const UserMenu: React.FC = () => {
    const { user, role, logout } = useAuth();
    const [isLoginOpen, setIsLoginOpen] = useState(false);
    const [isUserPanelOpen, setIsUserPanelOpen] = useState(false);
    const isGuest = !user || user.isAnonymous;
    const isAdmin = role === 'admin';

    // Obecność jest zgłaszana raz, dla każdego zalogowanego (także gościa), dopóki pasek jest na ekranie
    useReportPresence();
    const online = useOnlineUsers(isAdmin);

    return (
        <div className={styles.userMenu}>
            {!isGuest && <span className={styles.userEmail} title={user?.email ?? undefined}>{user?.email}</span>}
            <CommentBell />
            {!isGuest && (
                <button
                    className={styles.button}
                    type="button"
                    onClick={() => setIsUserPanelOpen(true)}
                    aria-label={isAdmin ? `Panel (${online.length} online)` : undefined}
                    title={isAdmin ? `Panel użytkownika, ${online.length} online` : 'Panel użytkownika'}
                >
                    Panel
                    {isAdmin && (
                        <>
                            {' '}
                            <span className={styles.onlineDot} aria-hidden="true" />
                            {online.length}
                        </>
                    )}
                </button>
            )}
            {isGuest ? (
                <button className={styles.button} type="button" onClick={() => setIsLoginOpen(true)}>
                    Zaloguj się
                </button>
            ) : (
                <button className={styles.button} type="button" onClick={logout}>
                    Wyloguj
                </button>
            )}
            {isUserPanelOpen && !isGuest && <UserPanel online={online} onClose={() => setIsUserPanelOpen(false)} />}
            {isLoginOpen && isGuest && <LoginScreen onClose={() => setIsLoginOpen(false)} />}
        </div>
    );
};

export default UserMenu;
