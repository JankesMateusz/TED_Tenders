import React, { useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';
import styles from './Auth.module.css';
import DevManifestTool from './DevManifestTool'; // DEV-MANIFEST: tymczasowe, usunąć razem z plikiem

interface EnqueueDocsChecksResult {
    enqueued: number;
    candidates: number;
}

const enqueueDocsChecks = httpsCallable<{ sinceDay?: string }, EnqueueDocsChecksResult>(functions, 'enqueueDocsChecks');
const requeueProfileDocsChecks = httpsCallable<void, EnqueueDocsChecksResult>(functions, 'requeueProfileDocsChecks');

/** Zawartość zakładki „Administracja”: narzędzia utrzymaniowe (tylko administrator). */
const AdminPanel: React.FC = () => {
    const [docsSinceDay, setDocsSinceDay] = useState('');
    const [isQueueingDocs, setIsQueueingDocs] = useState(false);
    const [docsMessage, setDocsMessage] = useState<{ text: string; isError: boolean } | null>(null);

    // Jednorazowe nadrobienie przetargów IT sprzed wdrożenia automatycznego sprawdzania; serwer kolejkuje je po jednym na sekundę
    const handleQueueDocs = async () => {
        const scope = docsSinceDay ? `przetargów IT opublikowanych od ${docsSinceDay}` : 'wszystkich przetargów IT w bazie';
        if (!window.confirm(`Zakolejkować sprawdzenie dokumentów dla ${scope}, które jeszcze nie były sprawdzane? Serwer zapyta platformy o listy plików (ok. 1 zapytanie na sekundę).`)) return;
        setIsQueueingDocs(true);
        setDocsMessage(null);
        try {
            const { data } = await enqueueDocsChecks(docsSinceDay ? { sinceDay: docsSinceDay } : {});
            setDocsMessage({
                text: data.enqueued > 0
                    ? `Zakolejkowano sprawdzenie ${data.enqueued} przetargów (przetargów IT w bazie: ${data.candidates}). Wyniki pojawią się na kartach w ciągu kilku minut.`
                    : `Nic do zakolejkowania: wszystkie przetargi IT w tym zakresie mają już wynik (przetargów IT w bazie: ${data.candidates}).`,
                isError: false
            });
        } catch (error) {
            console.error('Kolejkowanie sprawdzeń dokumentów nie powiodło się:', error);
            setDocsMessage({ text: (error as { message?: string })?.message || 'Nie udało się zakolejkować sprawdzeń.', isError: true });
        } finally {
            setIsQueueingDocs(false);
        }
    };

    // Wznawia sprawdzanie przetargów, których link prowadzi do profilu zamawiającego, a które zostały oznaczone przed ponawianiem tego stanu
    const handleRequeueProfileDocs = async () => {
        if (!window.confirm('Wznowić sprawdzanie dokumentów dla przetargów, których link prowadzi do strony zamawiającego (a nie do postępowania)? Serwer zapyta platformy o listy postępowań (ok. 1 zapytanie na sekundę).')) return;
        setIsQueueingDocs(true);
        setDocsMessage(null);
        try {
            const { data } = await requeueProfileDocsChecks();
            setDocsMessage({
                text: data.enqueued > 0
                    ? `Wznowiono sprawdzanie ${data.enqueued} przetargów (z linkiem do strony zamawiającego: ${data.candidates}). Wyniki pojawią się na kartach w ciągu kilku godzin.`
                    : `Nic do wznowienia: przetargi z linkiem do strony zamawiającego (${data.candidates}) mają już zaplanowane sprawdzenie albo wyczerpały limit.`,
                isError: false
            });
        } catch (error) {
            console.error('Wznawianie sprawdzeń dokumentów nie powiodło się:', error);
            setDocsMessage({ text: (error as { message?: string })?.message || 'Nie udało się wznowić sprawdzeń.', isError: true });
        } finally {
            setIsQueueingDocs(false);
        }
    };

    return (
        <>
            <h3 style={{ margin: '0 0 8px' }}>Sprawdzanie dokumentów</h3>
            <p style={{ margin: '0 0 8px' }}>
                <small className={styles.role}>
                    Nowe przetargi IT są sprawdzane automatycznie. Ten przycisk obejmuje także te, które były w bazie wcześniej i nie mają jeszcze wyniku.
                </small>
            </p>
            <div className={styles.inviteRow}>
                <input
                    className={styles.input}
                    type="date"
                    aria-label="Tylko przetargi opublikowane od (puste = wszystkie)"
                    title="Tylko przetargi opublikowane od tej daty (puste = wszystkie)"
                    value={docsSinceDay}
                    onChange={(event) => setDocsSinceDay(event.target.value)}
                />
                <button className={styles.primaryButton} style={{ margin: 0 }} type="button" disabled={isQueueingDocs} onClick={handleQueueDocs}>
                    {isQueueingDocs ? 'Kolejkowanie...' : 'Sprawdź dokumenty'}
                </button>
            </div>
            <p style={{ margin: '8px 0' }}>
                <small className={styles.role}>
                    Przetargi, w których ogłoszenie podaje tylko stronę zamawiającego, są teraz sprawdzane ponownie. Ten przycisk wznawia te, które zostały oznaczone wcześniej.
                </small>
            </p>
            <button className={styles.primaryButton} style={{ margin: 0 }} type="button" disabled={isQueueingDocs} onClick={handleRequeueProfileDocs}>
                {isQueueingDocs ? 'Kolejkowanie...' : 'Wznów sprawdzanie stron zamawiających'}
            </button>
            {docsMessage && <p className={docsMessage.isError ? styles.error : styles.role} role={docsMessage.isError ? 'alert' : 'status'}>{docsMessage.text}</p>}

            <DevManifestTool /> {/* DEV-MANIFEST: tymczasowe */}
        </>
    );
};

export default AdminPanel;
