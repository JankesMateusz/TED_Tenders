import React, { useEffect, useRef, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useCommentNotifications } from '../context/CommentNotificationsContext';
import { isUnread } from '../utils/commentNotifications';
import { formatAway } from '../utils/awaySummary';
import { TenderComment } from '../types/TenderComment';
import headerStyles from './Header.module.css';
import styles from './CommentBell.module.css';

interface TenderInfo {
    title: string;
    link: string | null;
}

const DROPDOWN_WIDTH = 340;
const MARGIN = 8;

/** Lista pod dzwonkiem, ale zawsze w całości na ekranie (pasek się zawija, więc dzwonek bywa przy lewej krawędzi). */
const dropdownPosition = (bell: DOMRect): React.CSSProperties => {
    const width = Math.min(DROPDOWN_WIDTH, window.innerWidth - 2 * MARGIN);
    const left = Math.max(MARGIN, Math.min(bell.right - width, window.innerWidth - width - MARGIN));
    return { top: bell.bottom + MARGIN, left, width, maxHeight: window.innerHeight - bell.bottom - 2 * MARGIN };
};

const findCard = (tenderId: string): HTMLElement | undefined =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-tender-id]')).find((el) => el.dataset.tenderId === tenderId);

/** Dzwonek z licznikiem nowych komentarzy innych osób i ich listą. */
const CommentBell: React.FC = () => {
    const { enabled, comments, readAt, unreadCount, markRead, muted, toggleMuted } = useCommentNotifications();
    const [isOpen, setIsOpen] = useState(false);
    // Punkt odniesienia z chwili otwarcia, żeby nowe zostały wyróżnione mimo oznaczenia jako przeczytane
    const [openedSince, setOpenedSince] = useState<Date | null>(null);
    const [tenders, setTenders] = useState<Record<string, TenderInfo>>({});
    const [position, setPosition] = useState<React.CSSProperties>({});
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (isOpen && unreadCount > 0) markRead();
    }, [isOpen, unreadCount, markRead]);

    useEffect(() => {
        if (!isOpen) return;
        const missing = Array.from(new Set(comments.map((c) => c.tenderId))).filter((id) => !tenders[id]);
        if (missing.length === 0) return;
        Promise.all(missing.map(async (id): Promise<[string, TenderInfo]> => {
            const data = (await getDoc(doc(db, 'tenders', id))).data();
            return [id, { title: data?.title ?? id, link: data?.link ?? null }];
        }))
            .then((entries) => setTenders((current) => ({ ...current, ...Object.fromEntries(entries) })))
            .catch((error) => console.warn('Nie udało się wczytać przetargów do powiadomień:', error));
    }, [isOpen, comments, tenders]);

    useEffect(() => {
        if (!isOpen) return;
        const onPointer = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) setIsOpen(false);
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('pointerdown', onPointer);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('pointerdown', onPointer);
            document.removeEventListener('keydown', onKey);
        };
    }, [isOpen]);

    if (!enabled) return null;

    const toggle = () => {
        if (!isOpen) {
            setOpenedSince(readAt);
            if (rootRef.current) setPosition(dropdownPosition(rootRef.current.getBoundingClientRect()));
        }
        setIsOpen(!isOpen);
    };

    const showCard = (comment: TenderComment) => {
        const card = findCard(comment.tenderId);
        if (!card) return;
        setIsOpen(false);
        card.scrollIntoView({ block: 'center' });
        card.focus({ preventScroll: true });
    };

    const label = unreadCount > 0 ? `Powiadomienia o komentarzach, nowe: ${unreadCount}` : 'Powiadomienia o komentarzach';

    return (
        <div className={styles.root} ref={rootRef}>
            <button
                type="button"
                className={`${headerStyles.button} ${headerStyles.iconButton} ${styles.bell}`}
                onClick={toggle}
                aria-label={label}
                aria-expanded={isOpen}
                title={label}
            >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8" />
                    <path d="M10 21h4" />
                </svg>
                {unreadCount > 0 && <span className={styles.count} aria-hidden="true">{unreadCount}</span>}
            </button>
            {isOpen && (
                <div className={styles.dropdown} style={position} role="dialog" aria-label="Nowe komentarze">
                    <div className={styles.header}>
                        <strong>Komentarze</strong>
                        <label className={styles.sound}>
                            <input type="checkbox" checked={!muted} onChange={toggleMuted} /> Dźwięk
                        </label>
                    </div>
                    {comments.length === 0 && <p className={styles.meta}>Brak komentarzy od innych osób.</p>}
                    <ul className={styles.list}>
                        {comments.map((comment) => {
                            const tender = tenders[comment.tenderId];
                            const onPage = findCard(comment.tenderId) !== undefined;
                            return (
                                <li key={comment.id} className={`${styles.item} ${isUnread(comment, openedSince) ? styles.unread : ''}`}>
                                    <div className={styles.meta}>
                                        {comment.authorEmail}, {formatAway(comment.createdAt, new Date())} temu
                                        {isUnread(comment, openedSince) && <span className={styles.visuallyHidden}> (nowy)</span>}
                                    </div>
                                    <div className={styles.text}>{comment.text}</div>
                                    {onPage ? (
                                        <button type="button" className={styles.tender} onClick={() => showCard(comment)}>
                                            {tender?.title ?? comment.tenderId}
                                        </button>
                                    ) : tender?.link ? (
                                        <a className={styles.tender} href={tender.link} target="_blank" rel="noopener noreferrer">
                                            {tender.title} (ogłoszenie w nowej karcie)
                                        </a>
                                    ) : (
                                        <span className={styles.meta}>{tender?.title ?? 'Wczytywanie...'}</span>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </div>
    );
};

export default CommentBell;
