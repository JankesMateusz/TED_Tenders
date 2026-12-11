import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Timestamp, collection, doc, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from './AuthContext';
import { TenderComment } from '../types/TenderComment';
import { commentFromDoc } from '../utils/tenderMapping';
import { AWAY_SUMMARY_ENABLED } from '../utils/awaySummary';
import { MAX_NOTIFICATIONS, isUnread, othersComments, titleWithCount } from '../utils/commentNotifications';
import { isSoundMuted, playCommentSound, setSoundMuted, unlockSoundOnInteraction } from '../utils/notificationSound';
import { setFaviconBadge } from '../utils/faviconBadge';

interface CommentNotificationsValue {
    /** Powiadomienia działają dla zalogowanego konta (nie dla gościa) przy włączonej fladze. */
    enabled: boolean;
    comments: TenderComment[];
    /** Kiedy ostatnio otwarto dzwonek. */
    readAt: Date | null;
    unreadCount: number;
    markRead: () => void;
    muted: boolean;
    toggleMuted: () => void;
}

const CommentNotificationsContext = createContext<CommentNotificationsValue>({
    enabled: false, comments: [], readAt: null, unreadCount: 0,
    markRead: () => undefined, muted: false, toggleMuted: () => undefined
});

export const useCommentNotifications = (): CommentNotificationsValue => useContext(CommentNotificationsContext);

/** Jeden nasłuch najnowszych komentarzy dla dzwonka, tytułu karty, ikony i dźwięku. */
export const CommentNotificationsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    const uid = user && !user.isAnonymous ? user.uid : null;
    const enabled = AWAY_SUMMARY_ENABLED && uid !== null;
    const [all, setAll] = useState<TenderComment[]>([]);
    const [readAt, setReadAt] = useState<Date | null>(null);
    const [muted, setMuted] = useState(isSoundMuted);
    // Komentarze widziane przez nasłuch; null do pierwszego wczytania (zaległe nie dzwonią)
    const known = useRef<Set<string> | null>(null);

    const markRead = useCallback(() => {
        if (!uid) return;
        setDoc(doc(db, 'userState', uid), { commentsReadAt: serverTimestamp() }, { merge: true })
            .catch((error) => console.warn('Zapis przeczytanych komentarzy nie powiódł się:', error));
    }, [uid]);

    useEffect(() => {
        setAll([]);
        setReadAt(null);
        known.current = null;
        if (!enabled || !uid) return;

        const stopState = onSnapshot(doc(db, 'userState', uid), { includeMetadataChanges: true }, (snapshot) => {
            const value = snapshot.data({ serverTimestamps: 'estimate' })?.commentsReadAt as Timestamp | undefined;
            if (value) setReadAt(value.toDate());
            // Pierwsze użycie: liczymy od teraz. Z pamięci podręcznej nie wiadomo, czy pola naprawdę brakuje.
            else if (!snapshot.metadata.fromCache) markRead();
        }, (error) => console.warn('Nie udało się wczytać stanu powiadomień:', error));

        const stopComments = onSnapshot(
            query(collection(db, 'comments'), orderBy('createdAt', 'desc'), limit(MAX_NOTIFICATIONS)),
            { includeMetadataChanges: true },
            (snapshot) => {
                const next = snapshot.docs.map((d) => commentFromDoc(d.data({ serverTimestamps: 'estimate' }), d.id));
                setAll(next);
                if (known.current) {
                    // Tylko dodane po pierwszym wczytaniu; starszy, który wsunął się po usunięciu innego, nie dzwoni
                    const newest = known.current;
                    const arrived = othersComments(next, uid)
                        .find((c) => !newest.has(c.id) && Date.now() - c.createdAt.getTime() < 5 * 60 * 1000);
                    if (arrived) playCommentSound(arrived.id);
                } else if (snapshot.metadata.fromCache) {
                    return;
                }
                known.current = new Set(next.map((c) => c.id));
            },
            (error) => console.warn('Nie udało się wczytać powiadomień o komentarzach:', error)
        );

        const stopUnlock = unlockSoundOnInteraction();
        return () => {
            stopState();
            stopComments();
            stopUnlock();
        };
    }, [enabled, uid, markRead]);

    const comments = useMemo(() => (uid ? othersComments(all, uid) : []), [all, uid]);
    const unreadCount = comments.filter((c) => isUnread(c, readAt)).length;

    useEffect(() => {
        if (unreadCount === 0) return;
        const title = document.title;
        document.title = titleWithCount(title, unreadCount);
        setFaviconBadge(true);
        return () => {
            document.title = title;
            setFaviconBadge(false);
        };
    }, [unreadCount]);

    const toggleMuted = useCallback(() => {
        setMuted((current) => {
            setSoundMuted(!current);
            return !current;
        });
    }, []);

    const value = useMemo(
        () => ({ enabled, comments, readAt, unreadCount, markRead, muted, toggleMuted }),
        [enabled, comments, readAt, unreadCount, markRead, muted, toggleMuted]
    );
    return <CommentNotificationsContext.Provider value={value}>{children}</CommentNotificationsContext.Provider>;
};
